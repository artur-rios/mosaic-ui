// The three-way merge of a note's text (FR-SY-04, UC-15 AF-01): the changes each side made since the merge base are
// both applied, line by line, the way diff3 does. Where both sides changed the same lines differently, there is no
// merged text: the caller keeps its own version in the note and the other beside it as a conflict copy (FR-SY-05,
// UC-16), so no conflict markers are ever written into a note.

/** The text's lines, each with its line break; the last without one when the text does not end with one. */
function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/(?<=\n)/u);
}

/** The most cells the table between the common ends may have: past it, the lines between stay unpaired. */
const MAX_PAIRING_CELLS = 4_000_000;

/**
 * For each line of `a`, the index of the line of `b` a longest common subsequence pairs it with: undefined when none.
 * Lines common to both ends are paired first, so the table covers only what lies between; when that is too large to
 * compare in reasonable memory, those lines are left unpaired, which reads as one change.
 */
export function pairLines(a: readonly string[], b: readonly string[]): (number | undefined)[] {
  const pairs: (number | undefined)[] = new Array<number | undefined>(a.length).fill(undefined);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    pairs[start] = start;
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
    pairs[endA] = endB;
  }
  const rows = endA - start;
  const columns = endB - start;
  if ((rows + 1) * (columns + 1) > MAX_PAIRING_CELLS) {
    return pairs;
  }
  // lengths[i][j]: the longest common subsequence of a[start+i..endA) and b[start+j..endB).
  const width = columns + 1;
  const lengths = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i * width + j] =
        a[start + i] === b[start + j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (a[start + i] === b[start + j]) {
      pairs[start + i] = start + j;
      i++;
      j++;
    } else if ((lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

/**
 * Merges `ours` and `theirs`, both changed from `base`: the merged text, or null when both sides changed the same lines
 * differently (FR-SY-05).
 */
export function mergeText(base: string, ours: string, theirs: string): string | null {
  const o = splitLines(base);
  const a = splitLines(ours);
  const b = splitLines(theirs);
  const toA = pairLines(o, a);
  const toB = pairLines(o, b);
  const out: string[] = [];
  let i = 0;
  let ia = 0;
  let ib = 0;

  while (i < o.length || ia < a.length || ib < b.length) {
    // A stable run: base lines both sides kept, where they are.
    let run = 0;
    while (i + run < o.length && toA[i + run] === ia + run && toB[i + run] === ib + run) {
      run++;
    }
    if (run > 0) {
      out.push(...o.slice(i, i + run));
      i += run;
      ia += run;
      ib += run;
      continue;
    }
    // An unstable chunk: up to the next base line both sides kept, or the end.
    let next = i;
    while (next < o.length && (toA[next] === undefined || toB[next] === undefined)) {
      next++;
    }
    const endA = next < o.length ? (toA[next] ?? a.length) : a.length;
    const endB = next < o.length ? (toB[next] ?? b.length) : b.length;
    const chunkO = o.slice(i, next);
    const chunkA = a.slice(ia, endA);
    const chunkB = b.slice(ib, endB);
    if (same(chunkA, chunkO)) {
      out.push(...chunkB);
    } else if (same(chunkB, chunkO) || same(chunkA, chunkB)) {
      out.push(...chunkA);
    } else {
      return null;
    }
    i = next;
    ia = endA;
    ib = endB;
  }

  return out.join('');
}
