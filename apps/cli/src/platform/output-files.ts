import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { MosaicError } from '@mosaic/core';

// The files the CLI writes on this computer at the user's word: `mosaic drawing export`'s images (UC-27). One that is
// already there is never replaced unless the user says so (--force), and the check is the write itself (an exclusive
// create), so nothing can come in between. Messages name no file.

/** A file is already where the CLI would write: it is left as it is. */
export class OutputExistsError extends MosaicError {
  constructor() {
    super(
      'output-exists',
      'A file is already where the image would go: it is left as it is. Give --force to replace it, or another --output.',
    );
  }
}

/** The file cannot be written where the user said: its folder is missing or not writable, or it is a folder. */
export class OutputUnwritableError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'output-unwritable',
      'The image cannot be written there: check that its folder exists and can be written to, and that it is not a folder.',
      options,
    );
  }
}

export interface OutputFiles {
  /**
   * Writes `bytes` to `path`, relative to the working folder; a file already there is replaced only with `force`.
   * Answers the full path written.
   */
  write(path: string, bytes: Uint8Array, options: { force: boolean }): Promise<string>;
}

export interface NodeOutputFilesOptions {
  /** The working folder relative paths start from. */
  cwd: () => string;
}

export function createNodeOutputFiles(options: NodeOutputFilesOptions): OutputFiles {
  return {
    async write(path, bytes, { force }) {
      const full = resolve(options.cwd(), path);
      try {
        await writeFile(full, bytes, { flag: force ? 'w' : 'wx' });
      } catch (error) {
        throw (error as { code?: unknown }).code === 'EEXIST'
          ? new OutputExistsError()
          : new OutputUnwritableError({ cause: error });
      }
      return full;
    },
  };
}
