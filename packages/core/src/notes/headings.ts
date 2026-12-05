import { fencedBlocks } from './links';

// A note's headings and blocks (UC-21): what `[[Note#Heading]]` and `[[Note#^block]]` lead to, found as Obsidian finds
// them, and offered when a link to a heading is written.

/** A heading of a note. */
export interface NoteHeading {
  /** 1 for `#`, up to 6. */
  level: number;
  /** Its text, without the `#` marks around it. */
  text: string;
  /** Its line in the note, from 1. */
  line: number;
}

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/u;
const BLOCK = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/u;
/** What a link cannot hold of a heading, and what is ignored when one is compared: Obsidian writes them as spaces. */
const LINK_MARKS = /[#^[\]|:%\\]/gu;

/** The note's lines and their numbers, front matter and fenced code left out. */
function proseLines(text: string): { line: number; value: string }[] {
  const raw = text.split('\n');
  const lines = raw.map((value) => (value.endsWith('\r') ? value.slice(0, -1) : value));
  const code = fencedBlocks(text);
  let frontMatterEnd = 0;
  if (lines[0] === '---') {
    const close = lines.findIndex((value, index) => index > 0 && (value === '---' || value === '...'));
    frontMatterEnd = close === -1 ? 0 : close + 1;
  }
  const result: { line: number; value: string }[] = [];
  let offset = 0;
  lines.forEach((value, index) => {
    const start = offset;
    offset += (raw[index] ?? '').length + 1;
    if (index >= frontMatterEnd && !code.some(([from, to]) => start >= from && start < to)) {
      result.push({ line: index + 1, value });
    }
  });
  return result;
}

/** The note's headings, in order: ATX headings (`# …` to `###### …`) outside front matter and code. */
export function noteHeadings(text: string): NoteHeading[] {
  return proseLines(text).flatMap(({ line, value }) => {
    const match = ATX.exec(value);
    const heading = match?.[2]?.trim() ?? '';
    return match === null || heading === '' ? [] : [{ level: match[1]?.length ?? 1, text: heading, line }];
  });
}

/** A heading as a link writes it: the characters a link cannot hold become spaces. */
export function headingLinkText(heading: string): string {
  return heading.replace(LINK_MARKS, ' ').replace(/\s+/gu, ' ').trim();
}

function comparableHeading(heading: string): string {
  return headingLinkText(heading).normalize('NFC').toLowerCase();
}

/**
 * The line a link's subpath leads to in the note (UC-21 step 3): `#^id` the line ending with that block identifier,
 * `#Heading` the first heading of that text, and `#A#B` heading B under heading A; compared without case or the marks
 * a link cannot hold. Null when the note holds none (AF-02: the note opens at its start).
 */
export function findSubpath(text: string, subpath: string): number | null {
  const wanted = subpath.replace(/^#/u, '');
  if (wanted.startsWith('^')) {
    const id = wanted.slice(1).toLowerCase();
    const found = proseLines(text).find(({ value }) => BLOCK.exec(value)?.[1]?.toLowerCase() === id);
    return id === '' || found === undefined ? null : found.line;
  }
  const path = wanted
    .split('#')
    .map(comparableHeading)
    .filter((each) => each !== '');
  if (path.length === 0) {
    return null;
  }
  let next = 0;
  let level = 0;
  for (const heading of noteHeadings(text)) {
    if (next > 0 && heading.level <= level) {
      // Out of the heading matched so far: the path starts again.
      next = 0;
      level = 0;
    }
    if (comparableHeading(heading.text) === path[next]) {
      if (next === path.length - 1) {
        return heading.line;
      }
      next++;
      level = heading.level;
    }
  }
  return null;
}
