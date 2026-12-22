import { pairLines } from '../sync/three-way-merge';

/** A change to a text: the range `from`–`to` of the text before it, in UTF-16 code units, replaced by `insert`. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** The text's lines, each with its line break; the last without one. */
function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/(?<=\n)/u);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The smallest change that turns `before` into `after`, both one chunk of lines: what the two share at their start and
 * at their end is left out, never splitting a character written as two code units. Null when they are the same.
 */
function refine(before: string, after: string, offset: number): TextChange | null {
  if (before === after) {
    return null;
  }
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) {
    start++;
  }
  if (start > 0 && start < shortest && isHighSurrogate(before.charCodeAt(start - 1))) {
    start--;
  }
  let end = 0;
  while (
    end < shortest - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  ) {
    end++;
  }
  if (end > 0 && end < shortest - start && isLowSurrogate(before.charCodeAt(before.length - end))) {
    end--;
  }
  return {
    from: offset + start,
    to: offset + before.length - end,
    insert: after.slice(start, after.length - end),
  };
}

/**
 * The changes that turn `before` into `after` (FR-NO-08): the lines both keep are paired as a longest common
 * subsequence and left out, and each run of lines between is narrowed to what changed in it. They are in order and do
 * not overlap, so what lies between two changes is exactly as it was.
 */
export function textChanges(before: string, after: string): TextChange[] {
  if (before === after) {
    return [];
  }
  const a = splitLines(before);
  const b = splitLines(after);
  const pairs = pairLines(a, b);
  const changes: TextChange[] = [];
  let i = 0;
  let j = 0;
  let offsetA = 0;
  const flush = (untilA: number, untilB: number) => {
    let chunkA = '';
    for (let k = i; k < untilA; k++) {
      chunkA += a[k] ?? '';
    }
    let chunkB = '';
    for (let k = j; k < untilB; k++) {
      chunkB += b[k] ?? '';
    }
    const change = refine(chunkA, chunkB, offsetA);
    if (change !== null) {
      changes.push(change);
    }
    offsetA += chunkA.length;
    i = untilA;
    j = untilB;
  };
  for (let k = 0; k < a.length; k++) {
    const paired = pairs[k];
    if (paired === undefined) {
      continue;
    }
    flush(k, paired);
    const line = a[k] ?? '';
    offsetA += line.length;
    i = k + 1;
    j = paired + 1;
  }
  flush(a.length, b.length);
  return changes;
}

/** Applies `changes`, in order and not overlapping, to `text`. */
export function applyTextChanges(text: string, changes: readonly TextChange[]): string {
  let result = '';
  let at = 0;
  for (const change of changes) {
    result += text.slice(at, change.from) + change.insert;
    at = change.to;
  }
  return result + text.slice(at);
}

/** Where `position` of a text lands once `changes` are applied, before or after text inserted exactly there. */
function mapPosition(position: number, changes: readonly TextChange[], after: boolean): number {
  let delta = 0;
  for (const change of changes) {
    const inserted = change.from === change.to;
    if (change.to < position || (change.to === position && (after || !inserted))) {
      delta += change.insert.length - (change.to - change.from);
    }
  }
  return position + delta;
}

function overlap(a: TextChange, b: TextChange): boolean {
  const ranges = a.from < b.to && b.from < a.to;
  const insertedInside = (x: TextChange, y: TextChange) => x.from === x.to && y.from < x.from && x.from < y.to;
  return ranges || insertedInside(a, b) || insertedInside(b, a);
}

/**
 * `theirs` with the changes that made `ours` from `base` applied to it as well, character by character: what was typed
 * while another change landed (UC-19 AF-01). Text both inserted at one place goes theirs first. Null when a change of
 * ours overlaps one of theirs, which only a three-way merge of the lines can settle.
 */
export function rebaseText(base: string, ours: string, theirs: string): string | null {
  const mine = textChanges(base, ours);
  const other = textChanges(base, theirs);
  const mapped: TextChange[] = [];
  for (const change of mine) {
    if (other.some((each) => overlap(change, each))) {
      return null;
    }
    const inserted = change.from === change.to;
    mapped.push({
      from: mapPosition(change.from, other, true),
      to: mapPosition(change.to, other, inserted),
      insert: change.insert,
    });
  }
  return applyTextChanges(theirs, mapped);
}
