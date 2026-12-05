import { codeRegions } from './links';

// A note's tags (FR-NO-13): `#tag` as Obsidian reads it. A tag starts at `#` at the start of a line or after a space,
// and holds letters of any script, digits, `_`, `-` and `/` (a nested tag, `#area/topic`), with at least one that is
// not a digit (`#1984` is not a tag). So a heading's `# `, a web address's `#fragment`, a link's `[[Note#Heading]]` and
// an escaped `\#` are not tags; nor is anything in code, in a `%% comment %%` or in the front matter.
//
// Tags compare without regard to case or Unicode composition: each is kept as its key, lowercased in NFC.

/** A tag written in a note. */
export interface NoteTagMention {
  /** The tag as written, without its `#`. */
  tag: string;
  /** Where it is in the text, its `#` included: `[start, end)`. */
  start: number;
  end: number;
}

const TAG = /(?<=^|\s)#([\p{L}\p{M}\p{N}_\-/]+)/gu;
const ONLY_DIGITS = /^[\p{N}/]*$/u;

/** Where the note's front matter ends: after its closing `---` (or `...`) line; 0 when it has none. */
function frontMatterEnd(text: string): number {
  const first = /^---\r?\n/u.exec(text);
  if (first === null) {
    return 0;
  }
  const close = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/mu.exec(text.slice(first[0].length));
  return close === null ? 0 : first[0].length + close.index + close[0].length;
}

/** The tags of a note's text, in order, as Obsidian finds them. */
export function parseTags(text: string): NoteTagMention[] {
  const skipped = [[0, frontMatterEnd(text)] as const, ...codeRegions(text)];
  const tags: NoteTagMention[] = [];
  for (const match of text.matchAll(TAG)) {
    const tag = (match[1] ?? '').replace(/\/+$/u, '');
    const start = match.index;
    const end = start + 1 + tag.length;
    if (tag === '' || ONLY_DIGITS.test(tag) || skipped.some(([from, to]) => start < to && end > from)) {
      continue;
    }
    tags.push({ tag, start, end });
  }
  return tags;
}

/** A tag as it is compared and kept in the index: without its `#`, lowercased, in NFC. */
export function tagKey(tag: string): string {
  return tag.trim().replace(/^#/u, '').normalize('NFC').toLowerCase();
}

/** The note's tags, each once, as keys, sorted. */
export function noteTags(text: string): string[] {
  return [...new Set(parseTags(text).map((mention) => tagKey(mention.tag)))].sort();
}

/** Whether the tag `key` is `wanted` or nested under it (`area/topic` is under `area`), as Obsidian's tag search finds. */
export function isTagUnder(key: string, wanted: string): boolean {
  return key === wanted || key.startsWith(`${wanted}/`);
}
