import { describe, expect, it } from 'vitest';

import {
  conflictCopiesIn,
  conflictCopyDate,
  conflictCopyPath,
  parseConflictCopy,
  renamedConflictCopy,
} from './conflict-copies';
import { entryNameProblem, MAX_NAME_BYTES } from './entry-names';

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe('conflictCopyPath (UC-16, FR-SY-05, FR-SY-07)', () => {
  it('given a note, when its conflict copy is named, then it is beside it, named after the note, the device and the date', () => {
    // Arrange
    const note = 'Shopping/List.md';

    // Act
    const copy = conflictCopyPath(note, 'Phone', '2026-12-05', []);

    // Assert
    expect(copy).toBe('Shopping/List (conflict copy from Phone, 2026-12-05).md');
  });

  it('given a drawing, an attachment, or a file without an extension, when named, then the tag goes before the extension', () => {
    // Arrange, Act and Assert
    expect(conflictCopyPath('Plan.excalidraw', 'Laptop', '2026-12-05', [])).toBe(
      'Plan (conflict copy from Laptop, 2026-12-05).excalidraw',
    );
    expect(conflictCopyPath('attachments/scan.png', 'Laptop', '2026-12-05', [])).toBe(
      'attachments/scan (conflict copy from Laptop, 2026-12-05).png',
    );
    expect(conflictCopyPath('README', 'Laptop', '2026-12-05', [])).toBe(
      'README (conflict copy from Laptop, 2026-12-05)',
    );
  });

  it('given a copy of that name already, in any case, when another is made the same day, then it is numbered before the extension', () => {
    // Arrange
    const taken = [
      'list (CONFLICT copy from Phone, 2026-12-05).md',
      'List (conflict copy from Phone, 2026-12-05) 2.md',
    ];

    // Act
    const copy = conflictCopyPath('List.md', 'Phone', '2026-12-05', taken);

    // Assert
    expect(copy).toBe('List (conflict copy from Phone, 2026-12-05) 3.md');
  });

  it('given a device name the vault cannot hold, when named, then its forbidden characters become hyphens, and an empty one says another device', () => {
    // Arrange, Act and Assert
    expect(conflictCopyPath('List.md', 'A/B:C?', '2026-12-05', [])).toBe(
      'List (conflict copy from A-B-C-, 2026-12-05).md',
    );
    expect(conflictCopyPath('List.md', '  ', '2026-12-05', [])).toBe(
      'List (conflict copy from another device, 2026-12-05).md',
    );
  });

  it('given a name that would pass 255 bytes, when named, then the title is shortened and the name stays valid (UC-18)', () => {
    // Arrange
    const note = `${'é'.repeat(200)}.md`;

    // Act
    const copy = conflictCopyPath(note, 'Phone', '2026-12-05', []);

    // Assert
    expect(bytes(copy)).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(entryNameProblem(copy)).toBeNull();
    expect(copy.endsWith(' (conflict copy from Phone, 2026-12-05).md')).toBe(true);
  });
});

describe('conflictCopyDate', () => {
  it('given a time, when a copy is dated, then the date is the UTC day as YYYY-MM-DD, the same on every device', () => {
    // Arrange, Act and Assert
    expect(conflictCopyDate(new Date('2026-12-05T23:59:59Z'))).toBe('2026-12-05');
    expect(conflictCopyDate(new Date('2026-01-02T00:00:00Z'))).toBe('2026-01-02');
  });
});

describe('parseConflictCopy', () => {
  it('given conflict copies, numbered or not, when read, then they name the file they copy, the device and the date', () => {
    // Arrange, Act and Assert
    expect(parseConflictCopy('Shopping/List (conflict copy from Phone, 2026-12-05).md')).toEqual({
      of: 'Shopping/List.md',
      device: 'Phone',
      date: '2026-12-05',
    });
    expect(parseConflictCopy('Plan (conflict copy from Ada, the laptop, 2026-12-05) 2.excalidraw')).toEqual({
      of: 'Plan.excalidraw',
      device: 'Ada, the laptop',
      date: '2026-12-05',
    });
    expect(parseConflictCopy('README (conflict copy from Laptop, 2026-12-05)')).toEqual({
      of: 'README',
      device: 'Laptop',
      date: '2026-12-05',
    });
  });

  it('given other names, when read, then they are no conflict copies', () => {
    // Arrange, Act and Assert
    expect(parseConflictCopy('List.md')).toBeNull();
    expect(parseConflictCopy('List (conflict copy from Phone).md')).toBeNull();
    expect(parseConflictCopy('List (copy from Phone, 2026-12-05).md')).toBeNull();
    expect(parseConflictCopy(' (conflict copy from Phone, 2026-12-05).md')).toBeNull();
  });

  it('given every name conflictCopyPath makes, when read, then it reads back as the file copied', () => {
    // Arrange
    const files = ['a/List.md', 'Plan.excalidraw', 'x/y/scan.tar.gz', 'README'];

    // Act and Assert
    for (const file of files) {
      expect(parseConflictCopy(conflictCopyPath(file, 'Phone', '2026-12-05', []))).toEqual({
        of: file,
        device: 'Phone',
        date: '2026-12-05',
      });
    }
  });
});

describe('conflictCopiesIn (UC-16 step 2)', () => {
  it('given files and their copies beside them, when looked for, then each file has its copies, and a copy whose file is gone, in another folder or renamed by the User is none', () => {
    // Arrange
    const paths = [
      'Work/Plan.md',
      'Work/Plan (conflict copy from Phone, 2026-12-05).md',
      'Work/plan (conflict copy from Laptop, 2026-12-06) 2.md',
      'Gone (conflict copy from Phone, 2026-12-05).md',
      'Plan (conflict copy from Phone, 2026-12-05).md',
      'Work/Plan kept by hand.md',
      'Sketch.excalidraw',
      'Sketch (conflict copy from Phone, 2026-12-05).excalidraw',
    ];

    // Act
    const copies = conflictCopiesIn(paths);

    // Assert
    expect([...copies.keys()].sort()).toEqual(['Sketch.excalidraw', 'Work/Plan.md']);
    expect(copies.get('Work/Plan.md')).toEqual([
      { path: 'Work/Plan (conflict copy from Phone, 2026-12-05).md', device: 'Phone', date: '2026-12-05' },
      { path: 'Work/plan (conflict copy from Laptop, 2026-12-06) 2.md', device: 'Laptop', date: '2026-12-06' },
    ]);
  });
});

describe('renamedConflictCopy (UC-20 with UC-16)', () => {
  it('given a copy and its file renamed or moved, when the copy follows, then it takes the new name beside it, free in its new folder', () => {
    // Arrange
    const copy = 'Work/Plan (conflict copy from Phone, 2026-12-05) 2.md';

    // Act and Assert
    expect(renamedConflictCopy(copy, 'Archive/Roadmap.md', [])).toBe(
      'Archive/Roadmap (conflict copy from Phone, 2026-12-05).md',
    );
    expect(renamedConflictCopy(copy, 'Roadmap.md', ['Roadmap (conflict copy from Phone, 2026-12-05).md'])).toBe(
      'Roadmap (conflict copy from Phone, 2026-12-05) 2.md',
    );
    expect(renamedConflictCopy('Plan.md', 'Roadmap.md', [])).toBeNull();
  });
});
