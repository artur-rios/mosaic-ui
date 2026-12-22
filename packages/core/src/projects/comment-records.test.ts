import { describe, expect, it } from 'vitest';

import { mergeFields, readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import {
  commentWriter,
  deleteCommentRecord,
  editCommentRecord,
  readCommentRecord,
  writeCommentRecord,
} from './comment-records';

// A comment's record (UC-64, §4.12 Comment): written, edited and deleted as fields, merged field by field, a deletion
// winning over any edit.

const ISSUE = '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90';
const LAPTOP = 'd4444444-0000-4000-8000-000000000000';
const CREATED = 1_765_000_000_000;

function merged(ours: Uint8Array, theirs: Uint8Array): Uint8Array {
  const mine = readFieldRecord(ours);
  const other = readFieldRecord(theirs);
  if (mine === null || other === null) {
    throw new Error('no record');
  }
  return writeFieldRecord(mergeFields(mine, other));
}

describe('comment records', () => {
  it('given a new comment, when written and read back, then it says its issue, text, writer and time, never edited or deleted', () => {
    // Act
    const read = readCommentRecord(
      writeCommentRecord({ workItem: ISSUE, body: '**Done**', device: LAPTOP, createdAt: CREATED }),
    );

    // Assert
    expect(read).toEqual({
      workItem: ISSUE,
      body: '**Done**',
      device: LAPTOP,
      createdAt: CREATED,
      editedAt: null,
      deletedAt: null,
    });
  });

  it('given a comment edited, when read, then it has the new text and when it was edited, the rest as it was', () => {
    // Arrange
    const written = writeCommentRecord({ workItem: ISSUE, body: 'First', device: LAPTOP, createdAt: CREATED });

    // Act
    const read = readCommentRecord(editCommentRecord(written, 'Second', CREATED + 60_000));

    // Assert
    expect(read).toMatchObject({ body: 'Second', editedAt: CREATED + 60_000, createdAt: CREATED, device: LAPTOP });
  });

  it('given a comment deleted, when read, then its text is gone and it says when it was deleted', () => {
    // Arrange
    const written = writeCommentRecord({ workItem: ISSUE, body: 'Secret', device: LAPTOP, createdAt: CREATED });

    // Act
    const deleted = deleteCommentRecord(written, CREATED + 1_000);

    // Assert
    expect(readCommentRecord(deleted)).toMatchObject({ body: '', deletedAt: CREATED + 1_000, workItem: ISSUE });
    expect(new TextDecoder().decode(deleted)).not.toContain('Secret');
  });

  it('given a deletion on one device and a later edit on another, when merged either way, then the deletion wins and the edit’s text is gone', () => {
    // Arrange
    const written = writeCommentRecord({ workItem: ISSUE, body: 'First', device: LAPTOP, createdAt: CREATED });
    const deleted = deleteCommentRecord(written, CREATED + 1_000);
    const edited = editCommentRecord(written, 'Edited later', CREATED + 3_600_000);

    // Act
    const one = readCommentRecord(merged(deleted, edited));
    const other = readCommentRecord(merged(edited, deleted));

    // Assert
    expect(one).toMatchObject({ body: '', deletedAt: CREATED + 1_000 });
    expect(other).toEqual(one);
    expect(new TextDecoder().decode(merged(deleted, edited))).not.toContain('Edited later');
  });

  it('given two edits on two devices, when merged either way, then the later one wins', () => {
    // Arrange
    const written = writeCommentRecord({ workItem: ISSUE, body: 'First', device: LAPTOP, createdAt: CREATED });
    const earlier = editCommentRecord(written, 'Earlier', CREATED + 1_000);
    const later = editCommentRecord(written, 'Later', CREATED + 2_000);

    // Act & Assert
    expect(readCommentRecord(merged(earlier, later))).toMatchObject({ body: 'Later', editedAt: CREATED + 2_000 });
    expect(readCommentRecord(merged(later, earlier))).toMatchObject({ body: 'Later', editedAt: CREATED + 2_000 });
  });

  it('given a comment, when its writer is asked, then it is the device that wrote it; none for what is no comment', () => {
    expect(commentWriter(writeCommentRecord({ workItem: ISSUE, body: 'x', device: LAPTOP, createdAt: CREATED }))).toBe(
      LAPTOP,
    );
    expect(commentWriter(new TextEncoder().encode('not json'))).toBeNull();
  });

  it.each([
    ['a body that is no record', new TextEncoder().encode('not json')],
    ['another format', writeFieldRecord({ format: 2, fields: { body: { v: 'x', t: 1 } } })],
    ['no issue', writeFieldRecord({ format: 1, fields: { body: { v: 'x', t: 1 }, device: { v: 'd', t: 1 } } })],
    [
      'a text that is no text',
      writeFieldRecord({
        format: 1,
        fields: {
          workItem: { v: 'i', t: 1 },
          body: { v: 3, t: 1 },
          device: { v: 'd', t: 1 },
          createdAt: { v: 1, t: 1 },
        },
      }),
    ],
    [
      'an edit time that is no time',
      writeFieldRecord({
        format: 1,
        fields: {
          workItem: { v: 'i', t: 1 },
          body: { v: 'x', t: 1 },
          device: { v: 'd', t: 1 },
          createdAt: { v: 1, t: 1 },
          editedAt: { v: 'yesterday', t: 1 },
        },
      }),
    ],
  ])('given %s, when read as a comment, then it is none', (_case, body) => {
    expect(readCommentRecord(body)).toBeNull();
  });
});
