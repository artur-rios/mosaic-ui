import { describe, expect, it } from 'vitest';

import { FOLDER_KIND, type ItemSummary } from '../sync/sync-items';
import {
  findTrashEntry,
  purgeDue,
  TRASH_DAYS,
  TRASH_LISTED_KINDS,
  TrashEntryAmbiguousError,
  TrashEntryInFolderError,
  TrashEntryInProjectError,
  TrashEntryNotFoundError,
  trashEntries,
  trashTimeLeft,
} from './trash';

// UC-51 step 1, FR-TR-02: the Trash lists each item with its deletion date and the days left before the purge, 30 days
// after it was deleted (FR-TR-06), a folder deleted with its contents as one entry (UC-50 AF-01).

const T = new Date('2027-01-14T09:00:00.000Z');
const LATER = new Date('2027-01-15T10:00:00.000Z');

function summary(itemId: string, kind: string, name: string, trashedAt: Date): ItemSummary {
  return { itemId, kind, name, trashedAt };
}

/** The entry of an item deleted on its own. */
function single(id: string, kind: string, path: string, trashedAt: Date) {
  return { id, kind, path, trashedAt, files: [path], folders: [], items: [{ itemId: id, kind, path }] };
}

function at(iso: string): Date {
  return new Date(iso);
}

describe('trashTimeLeft (FR-TR-02)', () => {
  it('given an item deleted now, when its time left is read, then it is purged 30 days later, with 30 days left', () => {
    // Act
    const left = trashTimeLeft(T, T, 'UTC');

    // Assert
    expect(TRASH_DAYS).toBe(30);
    expect(left).toEqual({ purgeAt: at('2027-02-13T09:00:00.000Z'), daysLeft: 30, expired: false });
  });

  it.each([
    ['the day before the purge', '2027-02-12T23:59:00.000Z', 1],
    ['the purge day, before its time', '2027-02-13T00:00:00.000Z', 0],
    ['the purge day, a minute before its time', '2027-02-13T08:59:00.000Z', 0],
  ])('given %s, when the time left is read, then %s days are left and it is not purged yet', (_case, now, days) => {
    // Act
    const left = trashTimeLeft(T, at(now), 'UTC');

    // Assert
    expect(left.daysLeft).toBe(days);
    expect(left.expired).toBe(false);
  });

  it('given 30 days passed and the purge not run yet, when the time left is read, then it is expired with no day left', () => {
    // Act
    const exactly = trashTimeLeft(T, at('2027-02-13T09:00:00.000Z'), 'UTC');
    const later = trashTimeLeft(T, at('2027-02-20T09:00:00.000Z'), 'UTC');

    // Assert
    expect(exactly).toMatchObject({ daysLeft: 0, expired: true });
    expect(later).toMatchObject({ daysLeft: 0, expired: true });
  });

  it.each([
    ['UTC', 29],
    ['America/Sao_Paulo', 30],
    ['Asia/Tokyo', 30],
  ])(
    'given an item deleted late in the evening, when read just after midnight UTC in %s, then the days count by its calendar',
    (timeZone, days) => {
      // Arrange: deleted 23:30 UTC; read an hour later, the next day in UTC, still the same day in São Paulo, and the
      // next day in Tokyo where the purge day is the next day too.
      const deleted = at('2027-01-14T23:30:00.000Z');

      // Act
      const left = trashTimeLeft(deleted, at('2027-01-15T00:30:00.000Z'), timeZone);

      // Assert
      expect(left.daysLeft).toBe(days);
    },
  );

  it('given no time zone, when the time left is read, then the device time zone is used', () => {
    // Act
    const left = trashTimeLeft(T, T);

    // Assert
    expect(left.purgeAt).toEqual(at('2027-02-13T09:00:00.000Z'));
    expect(left.daysLeft).toBe(30);
  });
});

describe('purgeDue (FR-TR-06, FR-TR-07)', () => {
  it.each([
    ['30 days to the millisecond', '2027-02-13T09:00:00.000Z', false],
    ['30 days and a millisecond', '2027-02-13T09:00:00.001Z', true],
    ['29 days', '2027-02-12T09:00:00.000Z', false],
    ['45 days', '2027-02-28T09:00:00.000Z', true],
  ])('given an item in the Trash for %s (at %s), when checked, then whether it is due is %s', (_case, now, due) => {
    // Act & Assert
    expect(purgeDue(T, at(now))).toBe(due);
  });

  it('given a trash time written in another time zone, when checked, then only the instant counts', () => {
    // Arrange: the same instant as T, a millisecond earlier, written at UTC-05:00.
    const trashedAt = at('2027-01-14T03:59:59.999-05:00');

    // Act & Assert
    expect(purgeDue(trashedAt, at('2027-02-13T09:00:00.000Z'))).toBe(true);
  });
});

describe('trashEntries (FR-TR-02)', () => {
  it('given a note, a drawing and an attachment deleted at different times, when listed, then each is an entry, the newest first', () => {
    // Arrange
    const trashed = [
      summary('n1', 'note', 'Plan.md', T),
      summary('d1', 'drawing', 'Sketch.excalidraw', LATER),
      summary('a1', 'attachment', 'Photos/cat.png', at('2027-01-14T12:00:00.000Z')),
    ];

    // Act
    const entries = trashEntries(trashed);

    // Assert
    expect(entries).toEqual([
      single('d1', 'drawing', 'Sketch.excalidraw', LATER),
      single('a1', 'attachment', 'Photos/cat.png', at('2027-01-14T12:00:00.000Z')),
      single('n1', 'note', 'Plan.md', T),
    ]);
  });

  it('given a folder deleted with its files and a folder in it, when listed, then they are one entry, the folder, holding them (UC-50 AF-01)', () => {
    // Arrange
    const trashed = [
      summary('f2', FOLDER_KIND, 'Work/Sub', T),
      summary('n2', 'note', 'work/Idea.md', T),
      summary('f1', FOLDER_KIND, 'Work', T),
      summary('a2', 'attachment', 'Work/Sub/cat.png', T),
      summary('n3', 'note', 'Workshop.md', T),
    ];

    // Act
    const entries = trashEntries(trashed);

    // Assert
    expect(entries).toEqual([
      {
        id: 'f1',
        kind: FOLDER_KIND,
        path: 'Work',
        trashedAt: T,
        files: ['Work/Sub/cat.png', 'work/Idea.md'],
        folders: ['Work', 'Work/Sub'],
        items: [
          { itemId: 'f1', kind: FOLDER_KIND, path: 'Work' },
          { itemId: 'f2', kind: FOLDER_KIND, path: 'Work/Sub' },
          { itemId: 'a2', kind: 'attachment', path: 'Work/Sub/cat.png' },
          { itemId: 'n2', kind: 'note', path: 'work/Idea.md' },
        ],
      },
      single('n3', 'note', 'Workshop.md', T),
    ]);
  });

  it('given a note of a folder deleted before the folder, when listed, then it is an entry of its own', () => {
    // Arrange
    const trashed = [summary('f1', FOLDER_KIND, 'Work', LATER), summary('n1', 'note', 'Work/Idea.md', T)];

    // Act
    const entries = trashEntries(trashed);

    // Assert
    expect(entries.map((entry) => [entry.id, entry.files, entry.folders])).toEqual([
      ['f1', [], ['Work']],
      ['n1', ['Work/Idea.md'], []],
    ]);
  });

  it('given two entries deleted at the same time, when listed, then they are in path order', () => {
    // Act
    const entries = trashEntries([summary('n2', 'note', 'b.md', T), summary('n1', 'note', 'a.md', T)]);

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['a.md', 'b.md']);
  });

  it('given a note pin and a kind the Trash does not list yet, when listed, then they are left out', () => {
    // Arrange
    const trashed = [
      summary('p1', 'pin', 'pin', T),
      summary('t1', 'task', 'task', T),
      summary('n1', 'note', 'a.md', T),
    ];

    // Act
    const entries = trashEntries(trashed);

    // Assert
    expect([...TRASH_LISTED_KINDS].sort()).toEqual(['attachment', 'drawing', FOLDER_KIND, 'note']);
    expect(entries.map((entry) => entry.id)).toEqual(['n1']);
  });

  it('given a kind of record listed by its feature, when listed, then each of its items is an entry of its own (FR-TR-03 for records)', () => {
    // Arrange
    const trashed = [summary('t1', 'task', 'task', T), summary('t2', 'task', 'task', LATER)];

    // Act
    const entries = trashEntries(trashed, new Set([...TRASH_LISTED_KINDS, 'task']));

    // Assert
    expect(entries).toEqual([
      { ...single('t2', 'task', 'task', LATER), files: [] },
      { ...single('t1', 'task', 'task', T), files: [] },
    ]);
  });
});

describe('findTrashEntry (UC-51 step 2)', () => {
  const entries = trashEntries([
    summary('F1000000-0000-4000-8000-000000000000', FOLDER_KIND, 'Work', T),
    summary('n2', 'note', 'Work/Idea.md', T),
    summary('n1', 'note', 'Plan.md', LATER),
    summary('n3', 'note', 'Old.md', T),
    summary('n4', 'note', 'old.md', LATER),
  ]);

  it('given an entry identifier in any case, when found, then answers that entry', () => {
    // Act
    const found = findTrashEntry(entries, 'f1000000-0000-4000-8000-000000000000');

    // Assert
    expect(found.path).toBe('Work');
  });

  it.each(['Plan.md', 'plan.MD', '/Plan.md', '\\Plan.md'])(
    'given the path %s, when found, then answers the entry deleted there',
    (given) => {
      // Act
      const found = findTrashEntry(entries, given);

      // Assert
      expect(found.id).toBe('n1');
    },
  );

  it.each(['Work/Idea.md', 'n2'])(
    'given %s, a file deleted with its folder, when found, then refuses, naming the folder to restore',
    (given) => {
      // Act
      const find = () => findTrashEntry(entries, given);

      // Assert
      expect(find).toThrow(TrashEntryInFolderError);
      expect(find).toThrow('“Work/Idea.md” went to the Trash with the folder “Work”: restore the folder.');
    },
  );

  it('given a path two entries were deleted at, when found, then refuses, asking for the identifier', () => {
    // Act
    const find = () => findTrashEntry(entries, 'OLD.md');

    // Assert
    expect(find).toThrow(TrashEntryAmbiguousError);
    expect(find).toThrow('2 items in the Trash match “OLD.md”: give the identifier of the one to restore.');
  });

  it("given entries named by the start of their ids (FR-CL-05), when found, then 8 characters name one, a start two share lists both, a path and another entry's id start list both, and fewer than 8 name the rule", () => {
    // Arrange
    const note = (id: string, path: string) => ({
      id,
      kind: 'note',
      path,
      trashedAt: T,
      files: [path],
      folders: [],
      items: [{ itemId: id, kind: 'note', path }],
    });
    const listed = [
      note('abcd0000-0001-4000-8000-000000000000', 'One.md'),
      note('abcd0000-0002-4000-8000-000000000000', 'Two.md'),
      note('ef123456-0003-4000-8000-000000000000', 'ef123456'),
      note('99990000-0004-4000-8000-000000000000', 'Four.md'),
    ];

    // Act
    const one = findTrashEntry(listed, 'abcd0000-0002');
    const shared = () => findTrashEntry(listed, 'ABCD0000');
    const pathAndId = () => findTrashEntry(listed, '99990000');
    const samePathAndId = findTrashEntry(listed, 'ef123456');
    const short = () => findTrashEntry(listed, 'abcd');

    // Assert
    expect(one.path).toBe('Two.md');
    expect(shared).toThrow(TrashEntryAmbiguousError);
    expect(shared).toThrow(
      expect.objectContaining({
        matches: [
          { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'note', title: 'One.md' },
          { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'note', title: 'Two.md' },
        ],
      }),
    );
    expect(pathAndId).not.toThrow();
    expect(samePathAndId.id).toBe('ef123456-0003-4000-8000-000000000000');
    expect(short).toThrow(expect.objectContaining({ code: 'id-prefix-too-short' }));
  });

  it("given a path that is one entry's and the start of another's id, when found, then it is refused listing both (FR-CL-05)", () => {
    // Arrange
    const note = (id: string, path: string) => ({
      id,
      kind: 'note',
      path,
      trashedAt: T,
      files: [path],
      folders: [],
      items: [{ itemId: id, kind: 'note', path }],
    });
    const listed = [
      note('11112222-0001-4000-8000-000000000000', 'abcd0000'),
      note('abcd0000-0002-4000-8000-000000000000', 'Two.md'),
    ];

    // Act
    const find = () => findTrashEntry(listed, 'abcd0000');

    // Assert
    expect(find).toThrow(
      expect.objectContaining({
        code: 'trash-entry-ambiguous',
        matches: [
          { id: '11112222-0001-4000-8000-000000000000', kind: 'note', title: 'abcd0000' },
          { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'note', title: 'Two.md' },
        ],
      }),
    );
  });

  it('given an entry to delete permanently, when a file deleted with its folder or a shared path is given, then the refusal says to delete (UC-52)', () => {
    // Act
    const inFolder = () => findTrashEntry(entries, 'Work/Idea.md', 'delete');
    const ambiguous = () => findTrashEntry(entries, 'OLD.md', 'delete');

    // Assert
    expect(inFolder).toThrow('“Work/Idea.md” went to the Trash with the folder “Work”: delete the folder.');
    expect(ambiguous).toThrow('2 items in the Trash match “OLD.md”: give the identifier of the one to delete.');
  });

  it('given a project in the Trash (UC-31), when found by its name in any case, then answers it; by one of its records, then refuses, naming the project', () => {
    // Arrange
    const project = {
      id: 'p1',
      kind: 'project',
      path: 'Home',
      trashedAt: T,
      files: [],
      folders: [],
      items: [
        { itemId: 'c1', kind: 'board-column', path: 'Home' },
        { itemId: 'p1', kind: 'project', path: 'Home' },
      ],
      project: { kind: 'Normal' as const, key: 'home', workItems: 0 },
    };

    // Act
    const found = findTrashEntry([...entries, project], 'HOME');
    const byRecord = () => findTrashEntry([...entries, project], 'c1', 'delete');

    // Assert
    expect(found.id).toBe('p1');
    expect(byRecord).toThrow(TrashEntryInProjectError);
    expect(byRecord).toThrow('That went to the Trash with the project “Home”: delete the project.');
  });

  it('given a path nothing in the Trash was at, when found, then refuses', () => {
    // Act
    const find = () => findTrashEntry(entries, 'Nothing.md');

    // Assert
    expect(find).toThrow(TrashEntryNotFoundError);
    expect(find).toThrow('Nothing in the Trash matches “Nothing.md”.');
  });
});
