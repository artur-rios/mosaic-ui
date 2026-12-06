import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor } from '../output';
import { createNodeOutputFiles, OutputExistsError, OutputUnwritableError } from './output-files';

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

async function workingFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-output-'));
  folders.push(folder);
  return folder;
}

const bytes = new Uint8Array([1, 2, 3]);

describe('createNodeOutputFiles (UC-27)', () => {
  it('given a path relative to the working folder, when written, then the file holds the bytes and its full path is answered', async () => {
    // Arrange
    const cwd = await workingFolder();
    const files = createNodeOutputFiles({ cwd: () => cwd });

    // Act
    const written = await files.write('Plan.png', bytes, { force: false });

    // Assert
    expect(written).toBe(join(cwd, 'Plan.png'));
    expect([...(await readFile(written))]).toEqual([1, 2, 3]);
  });

  it('given a file already there, when written without force, then it fails with code output-exists, exit 2, and the file is unchanged', async () => {
    // Arrange
    const cwd = await workingFolder();
    await writeFile(join(cwd, 'Plan.png'), 'kept');
    const files = createNodeOutputFiles({ cwd: () => cwd });

    // Act
    const act = files.write('Plan.png', bytes, { force: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(OutputExistsError);
    await expect(act).rejects.toMatchObject({ code: 'output-exists' });
    expect(exitCodeFor('output-exists')).toBe(2);
    expect(await readFile(join(cwd, 'Plan.png'), 'utf8')).toBe('kept');
  });

  it('given a file already there, when written with force, then it is replaced', async () => {
    // Arrange
    const cwd = await workingFolder();
    await writeFile(join(cwd, 'Plan.png'), 'replaced');
    const files = createNodeOutputFiles({ cwd: () => cwd });

    // Act
    await files.write(join(cwd, 'Plan.png'), bytes, { force: true });

    // Assert
    expect([...(await readFile(join(cwd, 'Plan.png')))]).toEqual([1, 2, 3]);
  });

  it.each([
    ['a folder that does not exist', 'missing/Plan.png'],
    ['a folder', 'folder'],
  ])(
    'given %s, when written, then it fails with code output-unwritable, exit 2, naming no file',
    async (_given, path) => {
      // Arrange
      const cwd = await workingFolder();
      await mkdir(join(cwd, 'folder'));
      const files = createNodeOutputFiles({ cwd: () => cwd });

      // Act
      const act = files.write(path, bytes, { force: true });

      // Assert
      await expect(act).rejects.toBeInstanceOf(OutputUnwritableError);
      await expect(act).rejects.toMatchObject({ code: 'output-unwritable' });
      expect(exitCodeFor('output-unwritable')).toBe(2);
      await expect(act).rejects.not.toMatchObject({ message: expect.stringContaining('Plan') as unknown });
    },
  );
});
