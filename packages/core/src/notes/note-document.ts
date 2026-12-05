import { textChanges } from './text-changes';

/** A line break as a file spells it. */
export type LineBreak = '\n' | '\r\n' | '\r';

/** A line of the file: its content's bytes from `start` to `end`, then its break's up to `breakEnd`. */
interface Line {
  start: number;
  end: number;
  breakEnd: number;
  /** The text the content decodes to. */
  text: string;
  /** Whether the content is valid UTF-8, so the text encodes back to exactly its bytes. */
  clean: boolean;
}

const CR = 0x0d;
const LF = 0x0a;
const BOM = [0xef, 0xbb, 0xbf] as const;
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lenient = new TextDecoder('utf-8', { ignoreBOM: true });
const encoder = new TextEncoder();

function decodeLine(bytes: Uint8Array): { text: string; clean: boolean } {
  try {
    return { text: strict.decode(bytes), clean: true };
  } catch {
    return { text: lenient.decode(bytes), clean: false };
  }
}

/** The number of bytes `text` takes in UTF-8. */
function utf8Length(text: string): number {
  let length = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      length += 1;
    } else if (code < 0x800) {
      length += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length += 4;
        i++;
      } else {
        length += 3;
      }
    } else {
      length += 3;
    }
  }
  return length;
}

function hasBom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2];
}

/** The file's lines: split at CR LF, CR and LF, which are bytes of their own in UTF-8, never part of a character. */
function linesOf(bytes: Uint8Array, start: number): Line[] {
  const lines: Line[] = [];
  let lineStart = start;
  let i = start;
  while (i < bytes.length) {
    const byte = bytes[i];
    if (byte !== CR && byte !== LF) {
      i++;
      continue;
    }
    const breakEnd = byte === CR && bytes[i + 1] === LF ? i + 2 : i + 1;
    lines.push({ start: lineStart, end: i, breakEnd, ...decodeLine(bytes.subarray(lineStart, i)) });
    lineStart = breakEnd;
    i = breakEnd;
  }
  lines.push({ start: lineStart, end: bytes.length, breakEnd: bytes.length, ...decodeLine(bytes.subarray(lineStart)) });
  return lines;
}

function breakOf(bytes: Uint8Array, line: Line): LineBreak {
  if (line.breakEnd - line.end === 2) {
    return '\r\n';
  }
  return bytes[line.end] === CR ? '\r' : '\n';
}

/**
 * A note's file as the editor writes it (FR-NO-08): its bytes, and its text with every line break as LF, the way the
 * editor holds it, without the byte order mark. A new text is saved by changing only the bytes of what changed: the
 * BOM, every line break the User did not touch (CR LF, CR or LF), a last line with or without a break, and bytes that
 * are not UTF-8 on lines the User did not edit stay exactly as they were. Line breaks the User types are written as
 * the file's first one, LF in a file without any.
 */
export class NoteDocument {
  /** The text, its line breaks as LF, without a BOM. */
  readonly text: string;
  /** The line break new lines get: the file's first, or LF. */
  readonly lineBreak: LineBreak;
  /** Whether the file has a line break at all, so that `lineBreak` is its own. */
  private readonly broken: boolean;
  private readonly lines: Line[];
  /** Where each line starts in the text. */
  private readonly offsets: number[];

  private constructor(readonly bytes: Uint8Array) {
    this.lines = linesOf(bytes, hasBom(bytes) ? BOM.length : 0);
    this.offsets = [];
    let offset = 0;
    for (const line of this.lines) {
      this.offsets.push(offset);
      offset += line.text.length + 1;
    }
    this.text = this.lines.map((line) => line.text).join('\n');
    const first = this.lines.find((line) => line.breakEnd > line.end);
    this.lineBreak = first === undefined ? '\n' : breakOf(bytes, first);
    this.broken = first !== undefined;
  }

  static decode(bytes: Uint8Array): NoteDocument {
    return new NoteDocument(bytes.slice());
  }

  /**
   * The document holding `other`'s text, a whole new file given for this one (the CLI's editor, `--from`, `--stdin`):
   * its bytes this one's with only the text that changed replaced, so line breaks or a BOM an editor changed on its own
   * stay as they were. A file without line breaks has none to keep: new ones are then `other`'s; an empty file has
   * nothing to keep, so it becomes `other` as given.
   */
  withTextOf(other: NoteDocument): NoteDocument {
    if (this.bytes.length === 0) {
      return other.bytes.length === 0 ? this : other;
    }
    return this.withText(other.text, this.broken ? this.lineBreak : other.lineBreak);
  }

  /** The document holding `text`, its bytes this one's with only what changed replaced. */
  withText(text: string, lineBreak: LineBreak = this.lineBreak): NoteDocument {
    const normalized = text.replace(/\r\n?/gu, '\n');
    const changes = textChanges(this.text, normalized);
    if (changes.length === 0) {
      return this;
    }
    const parts: Uint8Array[] = [];
    let at = 0;
    for (const change of changes) {
      const from = this.byteAt(change.from, 'start');
      const to = this.byteAt(change.to, 'end');
      const insert = from.before + change.insert + to.after;
      parts.push(this.bytes.subarray(at, from.byte), encoder.encode(insert.replace(/\n/gu, lineBreak)));
      at = to.byte;
    }
    parts.push(this.bytes.subarray(at));
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return new NoteDocument(bytes);
  }

  /**
   * The byte offset of the text's `position`. Inside a line that is not UTF-8, the position moves to the line's
   * `start` or `end`, and `before` or `after` hold the text it skipped, which is written again in its place.
   */
  private byteAt(position: number, side: 'start' | 'end'): { byte: number; before: string; after: string } {
    let low = 0;
    let high = this.lines.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.offsets[middle] ?? 0) <= position) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    const line = this.lines[low];
    if (line === undefined) {
      // Never: a document has a line, even when empty.
      return { byte: this.bytes.length, before: '', after: '' };
    }
    const column = position - (this.offsets[low] ?? 0);
    if (column >= line.text.length) {
      return { byte: line.end, before: '', after: '' };
    }
    if (line.clean) {
      return { byte: line.start + utf8Length(line.text.slice(0, column)), before: '', after: '' };
    }
    return side === 'start'
      ? { byte: line.start, before: line.text.slice(0, column), after: '' }
      : { byte: line.end, before: '', after: line.text.slice(column) };
  }
}
