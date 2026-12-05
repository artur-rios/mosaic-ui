import { describe, expect, it } from 'vitest';

import { NoteDocument } from './note-document';

const encoder = new TextEncoder();
const BOM = [0xef, 0xbb, 0xbf];

/** A file made of lines and the break after each (the last's may be ''), with or without a BOM. */
interface Sample {
  name: string;
  lines: string[];
  breaks: string[];
  bom: boolean;
}

function bytesOf(sample: Sample): Uint8Array {
  let raw = '';
  sample.lines.forEach((line, index) => {
    raw += line + (sample.breaks[index] ?? '');
  });
  const body = encoder.encode(raw);
  return sample.bom ? Uint8Array.from([...BOM, ...body]) : body;
}

/** The bytes the text `part` stands for in the file, its n-th line break being the file's `first + n`-th. */
function rawOf(part: string, sample: Sample, first: number): Uint8Array {
  let index = first;
  return encoder.encode(part.replace(/\n/gu, () => sample.breaks[index++] ?? '\n'));
}

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/**
 * Whether the edit could as well be read as one shifted by a line break: a break inserted or removed beside another,
 * which leaves the same text whichever of the two is the file's. Which raw break stays is then a matter of choice.
 */
function ambiguous(text: string, from: number, to: number, insert: string): boolean {
  const removed = text.slice(from, to);
  const edges = [insert, removed].some((part) => part.startsWith('\n') || part.endsWith('\n'));
  return edges && (text.charAt(from - 1) === '\n' || text.charAt(to) === '\n');
}

const INSERTS = ['x', 'é', '😀', '\t', '\n', '**', 'ção\nnova', ''];

const SAMPLES: Sample[] = [
  { name: 'LF with a final break', lines: ['# Title', '', 'Text.'], breaks: ['\n', '\n', '\n'], bom: false },
  { name: 'CRLF', lines: ['# Title', '', 'Text.'], breaks: ['\r\n', '\r\n', '\r\n'], bom: false },
  { name: 'no final break', lines: ['one', 'two'], breaks: ['\n', ''], bom: false },
  { name: 'a BOM and CRLF', lines: ['Olá', 'mundo'], breaks: ['\r\n', '\r\n'], bom: true },
  { name: 'tabs and non-ASCII', lines: ['\t- café', '\t\t- 😀 日本'], breaks: ['\n', ''], bom: false },
  { name: 'mixed breaks', lines: ['a', 'b', 'c', 'd'], breaks: ['\r\n', '\n', '\r', ''], bom: false },
];

describe('NoteDocument.decode', () => {
  it('given CRLF breaks, a BOM and no final break, when decoded, then the text has LF breaks and no BOM', () => {
    // Arrange
    const bytes = Uint8Array.from([...BOM, ...encoder.encode('a\r\nb\rc\nd')]);

    // Act
    const document = NoteDocument.decode(bytes);

    // Assert
    expect(document.text).toBe('a\nb\nc\nd');
    expect(document.lineBreak).toBe('\r\n');
    expect(document.bytes).toEqual(bytes);
  });

  it('given a file without line breaks, when decoded, then its breaks are LF', () => {
    // Act
    const document = NoteDocument.decode(encoder.encode('one line'));

    // Assert
    expect(document.lineBreak).toBe('\n');
    expect(document.text).toBe('one line');
  });

  it('given an empty file, when decoded, then the text is empty', () => {
    // Act
    const document = NoteDocument.decode(new Uint8Array());

    // Assert
    expect(document.text).toBe('');
    expect(document.bytes).toEqual(new Uint8Array());
  });
});

describe('NoteDocument.withText (FR-NO-08)', () => {
  it('given the same text, when applied, then the bytes are the same', () => {
    for (const sample of SAMPLES) {
      // Arrange
      const document = NoteDocument.decode(bytesOf(sample));

      // Act
      const next = document.withText(document.text);

      // Assert
      expect(next.bytes, sample.name).toEqual(bytesOf(sample));
    }
  });

  it('given a word typed in a CRLF file, when applied, then the CRLF breaks stay and only the word is new', () => {
    // Arrange
    const document = NoteDocument.decode(encoder.encode('# Title\r\n\r\nText.\r\n'));

    // Act
    const next = document.withText('# Title\n\nMore text.\n');

    // Assert
    expect(new TextDecoder().decode(next.bytes)).toBe('# Title\r\n\r\nMore text.\r\n');
  });

  it('given lines typed in a CRLF file, when applied, then the new breaks are CRLF too', () => {
    // Arrange
    const document = NoteDocument.decode(encoder.encode('a\r\nb'));

    // Act
    const next = document.withText('a\nnew\nb\nend');

    // Assert
    expect(new TextDecoder().decode(next.bytes)).toBe('a\r\nnew\r\nb\r\nend');
  });

  it('given a BOM, when the first line is edited, then the BOM stays', () => {
    // Arrange
    const document = NoteDocument.decode(Uint8Array.from([...BOM, ...encoder.encode('old')]));

    // Act
    const next = document.withText('new');

    // Assert
    expect([...next.bytes]).toEqual([...BOM, ...encoder.encode('new')]);
  });

  it('given bytes that are not UTF-8 on a line the User did not touch, when another line is edited, then those bytes stay', () => {
    // Arrange
    const invalid = [0x66, 0xff, 0xfe, 0x6f];
    const bytes = Uint8Array.from([...encoder.encode('first\n'), ...invalid, ...encoder.encode('\nlast')]);
    const document = NoteDocument.decode(bytes);

    // Act
    const next = document.withText(document.text.replace('last', 'final'));

    // Assert
    expect([...next.bytes]).toEqual([...encoder.encode('first\n'), ...invalid, ...encoder.encode('\nfinal')]);
  });

  it('given bytes that are not UTF-8 on the line the User edits, when applied, then that line is written as the text shows it', () => {
    // Arrange
    const bytes = Uint8Array.from([0x61, 0xff, 0x0a, 0x62]);
    const document = NoteDocument.decode(bytes);

    // Act
    const next = document.withText(`${document.text.slice(0, 2)}!\nb`);

    // Assert
    expect(next.text).toBe('a�!\nb');
    expect(next.bytes.slice(-2)).toEqual(Uint8Array.from([0x0a, 0x62]));
  });

  it('given text with CR breaks, when applied, then they count as line breaks of the file', () => {
    // Arrange
    const document = NoteDocument.decode(encoder.encode('a\r\nb'));

    // Act
    const next = document.withText('a\r\nb\rc');

    // Assert
    expect(new TextDecoder().decode(next.bytes)).toBe('a\r\nb\r\nc');
  });

  it('given random edits of a range, when applied, then every byte outside the range is as it was and the text is the edited one', () => {
    const next = generator(8);
    for (const sample of SAMPLES) {
      const bytes = bytesOf(sample);
      const document = NoteDocument.decode(bytes);
      for (let round = 0; round < 150; round++) {
        // Arrange
        const text = document.text;
        const from = Math.floor(next() * (text.length + 1));
        const to = Math.min(text.length, from + Math.floor(next() * 6));
        const safeFrom = /[\uDC00-\uDFFF]/u.test(text.charAt(from)) ? from - 1 : from;
        const safeTo = /[\uDC00-\uDFFF]/u.test(text.charAt(to)) ? to + 1 : to;
        const insert = INSERTS[Math.floor(next() * INSERTS.length)] ?? '';
        const edited = text.slice(0, safeFrom) + insert + text.slice(safeTo);
        if (ambiguous(text, safeFrom, safeTo, insert)) {
          continue;
        }
        const prefix = rawOf(text.slice(0, safeFrom), sample, 0);
        const suffix = rawOf(text.slice(safeTo), sample, (text.slice(0, safeTo).match(/\n/gu) ?? []).length);
        const head = sample.bom ? BOM.length + prefix.length : prefix.length;

        // Act
        const saved = document.withText(edited);

        // Assert
        expect(saved.text, sample.name).toBe(edited);
        expect(saved.bytes.slice(0, head), sample.name).toEqual(bytes.slice(0, head));
        expect(saved.bytes.slice(saved.bytes.length - suffix.length), sample.name).toEqual(suffix);
        expect(NoteDocument.decode(saved.bytes).text, sample.name).toBe(edited);
      }
    }
  });

  describe('NoteDocument.withTextOf (UC-19 AF-03)', () => {
    it('given a whole new file for a CRLF note whose editor wrote LF, when taken, then only the changed text is new and the breaks stay CRLF', () => {
      // Arrange
      const document = NoteDocument.decode(encoder.encode('# List\r\nmilk\r\n'));
      const edited = NoteDocument.decode(encoder.encode('# List\nmilk\neggs\n'));

      // Act
      const next = document.withTextOf(edited);

      // Assert
      expect(new TextDecoder().decode(next.bytes)).toBe('# List\r\nmilk\r\neggs\r\n');
    });

    it("given a note without line breaks, when a CRLF file is taken, then its breaks are the new file's", () => {
      // Arrange
      const document = NoteDocument.decode(new Uint8Array());
      const edited = NoteDocument.decode(encoder.encode('a\r\nb\r\n'));

      // Act
      const next = document.withTextOf(edited);

      // Assert
      expect(new TextDecoder().decode(next.bytes)).toBe('a\r\nb\r\n');
    });

    it('given an empty note, when a file with a BOM is taken, then the note is that file as given', () => {
      // Arrange
      const bytes = Uint8Array.from([...BOM, ...encoder.encode('olá\r\n')]);

      // Act
      const next = NoteDocument.decode(new Uint8Array()).withTextOf(NoteDocument.decode(bytes));

      // Assert
      expect(next.bytes).toEqual(bytes);
    });

    it('given the same text with other breaks and no BOM, when taken, then the note is unchanged', () => {
      // Arrange
      const document = NoteDocument.decode(Uint8Array.from([...BOM, ...encoder.encode('a\r\nb')]));

      // Act
      const next = document.withTextOf(NoteDocument.decode(encoder.encode('a\nb')));

      // Assert
      expect(next).toBe(document);
    });
  });
});
