import { MosaicError } from '../errors';
import { VaultFileNotFoundError } from '../storage/errors';
import { MAX_TASK_TITLE_LENGTH } from '../projects/task-fields';
import { codeRegions } from './links';
import type { Notes } from './notes';

// A note's checklist lines turned into work items (UC-37, FR-TK-17, BR-15). A checklist line is an unticked item of a
// task list, `- [ ] text`, with any list marker (`-`, `*`, `+`, `1.`, `1)`) and any indentation, outside code, comments
// and front matter, as Obsidian and CommonMark read them; a ticked one (`[x]`) is done already and offers nothing. It
// lives only in its note (BR-14, FR-TK-18): nothing here reads one into a project's views. Turned into a task, the line
// becomes a plain list item whose text links to the task by its item id, `- [text](mosaic://task/<id>)`, standard
// Markdown that other apps show as a link handing `mosaic://` to the app.

/** An unticked checklist line of a note (UC-37 step 1). */
export interface ChecklistLine {
  /** Its line in the note, from 0. */
  line: number;
  /** The spaces and tabs before its list marker. */
  indent: string;
  /** Its list marker: `-`, `*`, `+`, or a number and `.` or `)`. */
  marker: string;
  /** The spaces and tabs between the marker and the checkbox. */
  gap: string;
  /** Its text after the checkbox, trimmed: never empty. */
  text: string;
  /** The line as written, without its line break. */
  raw: string;
}

/** A task as a checklist line proposes it (UC-37 step 3, AF-01). */
export interface ChecklistTask {
  /** The line's text, or its first 200 characters when it is longer. */
  title: string;
  /** The rest of a longer text; null when the title holds it all. */
  description: string | null;
  /** Whether the text was longer than a title holds, so the description holds the rest (AF-01). */
  split: boolean;
}

/** A line that is not an unticked checklist line with text was asked to become a work item (UC-37 step 1). */
export class ChecklistLineNotFoundError extends MosaicError {
  constructor(message = 'That line is not an unticked checklist line, such as “- [ ] Buy paint”.') {
    super('checklist-line-not-found', message);
  }
}

const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\S.*)?$/u;
const UNTICKED = /^\[ \](?:[ \t]+(.*))?$/u;
const TASK_LINK = /^mosaic:\/\/task\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/iu;

/** The address of a link to the task `id`, which the app opens (UC-37 step 4). */
export function taskLinkOf(id: string): string {
  return `mosaic://task/${id}`;
}

/** The id of the task a link's address leads to, `mosaic://task/<id>`; null for any other address. */
export function taskIdOfLink(address: string): string | null {
  return TASK_LINK.exec(address.trim())?.[1]?.toLowerCase() ?? null;
}

/** How many columns a line's indentation takes, a tab to the next multiple of 4, as CommonMark counts them. */
function columns(indent: string): number {
  let count = 0;
  for (const character of indent) {
    count = character === '\t' ? count + 4 - (count % 4) : count + 1;
  }
  return count;
}

/** How many lines front matter takes at the note's start: none without it. */
function frontMatterLines(lines: readonly string[]): number {
  if (lines[0] !== '---') {
    return 0;
  }
  const close = lines.findIndex((value, index) => index > 0 && (value === '---' || value === '...'));
  return close === -1 ? 0 : close + 1;
}

/**
 * The note's unticked checklist lines with text, in order. Lines in fenced code, `%% comments %%` and front matter are
 * none; one indented four columns or more is one only within a list, where it is a nested item, and else indented code.
 */
export function checklistLines(text: string): ChecklistLine[] {
  const raw = text.split('\n');
  const lines = raw.map((value) => (value.endsWith('\r') ? value.slice(0, -1) : value));
  const code = codeRegions(text);
  const skipped = frontMatterLines(lines);
  const found: ChecklistLine[] = [];
  let inList = false;
  let offset = 0;
  lines.forEach((value, index) => {
    const start = offset;
    offset += (raw[index] ?? '').length + 1;
    if (index < skipped || value.trim() === '') {
      return;
    }
    const item = ITEM.exec(value);
    const indent = item?.[1] ?? /^[ \t]*/u.exec(value)?.[0] ?? '';
    const deep = columns(indent) >= 4;
    if (code.some(([from, to]) => start + indent.length >= from && start + indent.length < to)) {
      // Code at the margin ends the list; code in an item does not.
      inList = indent !== '' && inList;
      return;
    }
    if (deep) {
      // Indented code unless a list holds it.
      if (!inList) {
        return;
      }
    } else if (item === null) {
      // A paragraph at the margin ends the list; one indented continues an item.
      inList = indent !== '' && inList;
      return;
    }
    if (item === null) {
      return;
    }
    inList = true;
    const checkbox = UNTICKED.exec(item[4] ?? '');
    const said = checkbox?.[1]?.trim() ?? '';
    if (checkbox !== null && said !== '') {
      found.push({ line: index, indent, marker: item[2] ?? '', gap: item[3] ?? '', text: said, raw: value });
    }
  });
  return found;
}

/** The unticked checklist line with text at `line` (from 0); null when that line is none. */
export function checklistLineAt(text: string, line: number): ChecklistLine | null {
  return checklistLines(text).find((each) => each.line === line) ?? null;
}

/**
 * The task a checklist line's text proposes (step 3): titled with the text; past 200 characters, the first 200 for the
 * title and the rest for the description, both trimmed (AF-01). Characters are counted as the title's limit counts them.
 */
export function taskOfChecklistLine(text: string): ChecklistTask {
  const characters = Array.from(text.trim());
  if (characters.length <= MAX_TASK_TITLE_LENGTH) {
    return { title: characters.join(''), description: null, split: false };
  }
  return {
    title: characters.slice(0, MAX_TASK_TITLE_LENGTH).join('').trimEnd(),
    description: characters.slice(MAX_TASK_TITLE_LENGTH).join('').trim(),
    split: true,
  };
}

/**
 * The line's text as a link's text: its brackets escaped, so the link closes where it should; what is escaped already,
 * and code spans, where a bracket is text, stay as written; a backslash at its end is escaped, so it escapes nothing.
 */
function linkText(text: string): string {
  let written = '';
  let index = 0;
  while (index < text.length) {
    const character = text.charAt(index);
    if (character === '\\') {
      written += index + 1 < text.length ? text.slice(index, index + 2) : '\\\\';
      index += 2;
      continue;
    }
    if (character === '`') {
      const run = /^`+/u.exec(text.slice(index))?.[0] ?? '`';
      const close = closingRun(text, index + run.length, run.length);
      if (close !== -1) {
        written += text.slice(index, close + run.length);
        index = close + run.length;
        continue;
      }
      written += run;
      index += run.length;
      continue;
    }
    written += character === '[' || character === ']' ? `\\${character}` : character;
    index += 1;
  }
  return written;
}

/** Where a run of exactly `length` backticks closes a code span opened before `from`; -1 when none does. */
function closingRun(text: string, from: number, length: number): number {
  for (let index = from; index < text.length;) {
    const run = /^`+/u.exec(text.slice(index))?.[0];
    if (run === undefined) {
      index += 1;
    } else if (run.length === length) {
      return index;
    } else {
      index += run.length;
    }
  }
  return -1;
}

/**
 * The checklist line rewritten as a link to the task `taskId` (step 4): a plain list item, its indentation, marker and
 * spacing kept, its checkbox dropped, so it is no longer a checklist line (BR-14).
 */
export function linkedChecklistLine(line: ChecklistLine, taskId: string): string {
  return `${line.indent}${line.marker}${line.gap}[${linkText(line.text)}](${taskLinkOf(taskId)})`;
}

/**
 * The checklist line `original` in the note's `text` as it is now: at its place, as it was written; else the one
 * unticked checklist line with its text, wherever it went. Null when the line is gone, ticked or changed, or when more
 * than one has its text, so no line is guessed.
 */
export function findChecklistLine(text: string, original: ChecklistLine): ChecklistLine | null {
  const lines = checklistLines(text);
  const there = lines.find((line) => line.line === original.line && line.raw === original.raw);
  if (there !== undefined) {
    return there;
  }
  const same = lines.filter((line) => line.text === original.text);
  return same.length === 1 ? (same[0] ?? null) : null;
}

/** The note's `text` with the checklist line `original` linked to the task `taskId`; null when the line is not found. */
export function withChecklistLineLinked(text: string, original: ChecklistLine, taskId: string): string | null {
  const line = findChecklistLine(text, original);
  if (line === null) {
    return null;
  }
  const lines = text.split('\n');
  const ending = (lines[line.line] ?? '').endsWith('\r') ? '\r' : '';
  lines[line.line] = `${linkedChecklistLine(line, taskId)}${ending}`;
  return lines.join('\n');
}

/**
 * Rewrites the checklist line `original` of the note at `path` as a link to the task `taskId`, and saves the note
 * (step 4), merged with any change it had meanwhile as every save is. The line is found as the note is now
 * (findChecklistLine); answers false, the note left as it is, when it is not found or the note is no longer there.
 */
export async function linkChecklistLineInNote(
  notes: Pick<Notes, 'open' | 'save'>,
  path: string,
  original: ChecklistLine,
  taskId: string,
): Promise<boolean> {
  let opened: Awaited<ReturnType<Notes['open']>>;
  try {
    opened = await notes.open(path);
  } catch (error) {
    if (error instanceof VaultFileNotFoundError) {
      return false;
    }
    throw error;
  }
  const next = withChecklistLineLinked(opened.document.text, original, taskId);
  if (next === null) {
    return false;
  }
  await notes.save({ path, base: opened.document, next: opened.document.withText(next), itemId: opened.itemId });
  return true;
}
