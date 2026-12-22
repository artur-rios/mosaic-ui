import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EditorFailedError, NoteInputUnreadableError } from './errors';
import { createNodeNoteInput, temporaryFileName } from './note-input';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'mosaic-note-input-test-'));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

/** A shell script standing in for an editor: `body` runs with the file to edit as "$1". */
async function fakeEditor(body: string): Promise<string> {
  const path = join(work, 'editor.sh');
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o700);
  return path;
}

describe.skipIf(process.platform === 'win32')('createNodeNoteInput.edit (UC-19 AF-03)', () => {
  it('given $EDITOR, when a note is edited, then it opens a private copy in a private folder and answers what was saved', async () => {
    // Arrange
    const editor = await fakeEditor(
      [
        `stat -c %a "$1" > "${work}/file-mode"`,
        `stat -c %a "$(dirname "$1")" > "${work}/folder-mode"`,
        `printf %s "$1" > "${work}/path"`,
        `printf ' more\\r\\n' >> "$1"`,
      ].join('\n'),
    );
    const input = createNodeNoteInput({ env: { EDITOR: editor }, platform: 'linux', temporaryRoot: work });

    // Act
    const edited = await input.edit('Groceries.md', encoder.encode('milk\r\n'));

    // Assert
    expect(decoder.decode(edited)).toBe('milk\r\n more\r\n');
    expect((await readFile(join(work, 'file-mode'), 'utf8')).trim()).toBe('600');
    expect((await readFile(join(work, 'folder-mode'), 'utf8')).trim()).toBe('700');
    const path = await readFile(join(work, 'path'), 'utf8');
    expect(path.endsWith('/Groceries.md')).toBe(true);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('given $VISUAL and $EDITOR with arguments, when a note is edited, then $VISUAL runs, with its arguments', async () => {
    // Arrange
    const editor = await fakeEditor(`printf %s "$1" > "${work}/argument"; printf x > "$2"`);
    const input = createNodeNoteInput({
      env: { VISUAL: `${editor} --wait`, EDITOR: 'false' },
      platform: 'linux',
      temporaryRoot: work,
    });

    // Act
    const edited = await input.edit('Idea.md', new Uint8Array());

    // Assert
    expect(input.editor).toBe(`${editor} --wait`);
    expect(decoder.decode(edited)).toBe('x');
    expect(await readFile(join(work, 'argument'), 'utf8')).toBe('--wait');
  });

  it('given an editor that fails, when a note is edited, then it says so and the private copy is gone', async () => {
    // Arrange
    const editor = await fakeEditor(`printf %s "$1" > "${work}/path"; exit 3`);
    const input = createNodeNoteInput({ env: { EDITOR: editor }, platform: 'linux', temporaryRoot: work });

    // Act
    const act = input.edit('Idea.md', encoder.encode('secret'));

    // Assert
    await expect(act).rejects.toBeInstanceOf(EditorFailedError);
    await expect(act).rejects.toMatchObject({ message: expect.stringContaining('status 3') as string });
    await expect(stat(await readFile(join(work, 'path'), 'utf8'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('given no editor set, when a note is edited, then it fails naming $VISUAL, $EDITOR, --from and --stdin', async () => {
    // Arrange
    const input = createNodeNoteInput({ env: { VISUAL: ' ', EDITOR: '' }, platform: 'linux', temporaryRoot: work });

    // Act
    const act = input.edit('Idea.md', new Uint8Array());

    // Assert
    expect(input.editor).toBeNull();
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringMatching(/VISUAL.*EDITOR.*--from.*--stdin/u) as string,
    });
  });
});

describe('createNodeNoteInput.readStdin and readFile', () => {
  it('given standard input with CRLF, a BOM and non-ASCII, when read, then its bytes are as given', async () => {
    // Arrange
    const stdin = new PassThrough();
    const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, ...encoder.encode('olá\r\n\tmundo')]);
    const input = createNodeNoteInput({ env: {}, platform: 'linux', stdin });

    // Act
    const read = input.readStdin();
    stdin.end(Buffer.from(bytes));

    // Assert
    expect(await read).toEqual(bytes);
  });

  it('given a file, when read, then its bytes are as they are', async () => {
    // Arrange
    const bytes = encoder.encode('a\r\nb');
    await writeFile(join(work, 'from.md'), bytes);
    const input = createNodeNoteInput({ env: {}, platform: 'linux' });

    // Act
    const read = await input.readFile(join(work, 'from.md'));

    // Assert
    expect(read).toEqual(bytes);
  });

  it('given a file that is not there, when read, then it fails naming it', async () => {
    // Arrange
    const input = createNodeNoteInput({ env: {}, platform: 'linux' });

    // Act
    const act = input.readFile(join(work, 'missing.md'));

    // Assert
    await expect(act).rejects.toBeInstanceOf(NoteInputUnreadableError);
    await expect(act).rejects.toMatchObject({ message: expect.stringContaining('missing.md') as string });
  });
});

describe('temporaryFileName', () => {
  it.each([
    ['Projects/Groceries.md', 'Groceries.md'],
    ['Café 😀 list.md', 'Café - list.md'],
    ['$(rm -rf);`x`.md', '-rm -rf-x-.md'],
    ['Notes/no extension', 'no extension.md'],
    ['', 'note.md'],
  ])('given the note %j, when named, then the copy is %j', (path, name) => {
    expect(temporaryFileName(path)).toBe(name);
  });
});
