import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UsageError } from '../output';
import { EditorFailedError, NoteInputUnreadableError } from './errors';

/** Where `mosaic note edit` takes a note's new text from (UC-19 AF-03): an editor, a file or standard input. */
export interface NoteInput {
  /** The editor command `$VISUAL`, else `$EDITOR`, names; null when neither is set. */
  readonly editor: string | null;
  /**
   * Opens a private copy of `bytes`, named after the note at `path`, in the editor and answers it as the editor left
   * it. The copy is in a folder of its own only its user can open, readable and writable by its user only, and is
   * removed once the editor exits, whatever happened.
   */
  edit(path: string, bytes: Uint8Array): Promise<Uint8Array>;
  /** The file at `path`, as it is. */
  readFile(path: string): Promise<Uint8Array>;
  /** Standard input, read to its end, as it is. */
  readStdin(): Promise<Uint8Array>;
}

export interface NodeNoteInputOptions {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  stdin?: NodeJS.ReadableStream;
  /** Where the private folder is made: the system's temporary folder by default. */
  temporaryRoot?: string;
}

const MAX_NAME = 100;

/**
 * The private copy's name: the note's, so the editor knows it for Markdown, with nothing a shell or a file system could
 * take for something else, and `.md`.
 */
export function temporaryFileName(path: string): string {
  const name = (path.split('/').at(-1) ?? '').replace(/\.md$/iu, '');
  const safe = name
    .replace(/[^\p{L}\p{N} ._-]+/gu, '-')
    .replace(/^[ .]+|[ .]+$/gu, '')
    .slice(0, MAX_NAME);
  return `${safe === '' ? 'note' : safe}.md`;
}

function editorOf(env: Readonly<Record<string, string | undefined>>): string | null {
  for (const name of ['VISUAL', 'EDITOR']) {
    const value = env[name]?.trim() ?? '';
    if (value !== '') {
      return value;
    }
  }
  return null;
}

/**
 * Runs `editor` on `file` as a shell would, so `code --wait` or `vim -n` work: the file as its last argument, quoted.
 * Its screen goes to the terminal through stderr, so stdout keeps only the command's result (FR-CL-03). Ctrl-C is the
 * editor's while it runs.
 */
function runEditor(editor: string, file: string, platform: NodeJS.Platform): Promise<void> {
  const child =
    platform === 'win32'
      ? spawn(`${editor} "${file}"`, { shell: true, stdio: ['inherit', 2, 'inherit'] })
      : spawn('/bin/sh', ['-c', `${editor} "$@"`, editor, file], { stdio: ['inherit', 2, 'inherit'] });
  const ignore = () => undefined;
  process.on('SIGINT', ignore);
  return new Promise<void>((resolve, reject) => {
    child.on('error', (error) => {
      reject(new EditorFailedError('could not be started', { cause: error }));
    });
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new EditorFailedError(signal === null ? `exited with status ${String(code)}` : `was stopped (${signal})`),
        );
      }
    });
  }).finally(() => {
    process.off('SIGINT', ignore);
  });
}

export function createNodeNoteInput(options: NodeNoteInputOptions): NoteInput {
  const editor = editorOf(options.env);
  return {
    editor,

    async edit(path, bytes) {
      if (editor === null) {
        throw new UsageError(
          'No editor is set: set $VISUAL or $EDITOR, or give the text with --from <file> or --stdin.',
        );
      }
      // mkdtemp makes the folder readable by its user only (0700), so no one else can read the copy or swap it.
      const folder = await mkdtemp(join(options.temporaryRoot ?? tmpdir(), 'mosaic-note-'));
      try {
        const file = join(folder, temporaryFileName(path));
        await writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
        await runEditor(editor, file, options.platform);
        return new Uint8Array(await readFile(file));
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },

    async readFile(path) {
      try {
        return new Uint8Array(await readFile(path));
      } catch (error) {
        throw new NoteInputUnreadableError(path, { cause: error });
      }
    },

    async readStdin() {
      const chunks: Buffer[] = [];
      const stdin: AsyncIterable<Buffer | string> = options.stdin ?? process.stdin;
      for await (const chunk of stdin) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      return new Uint8Array(Buffer.concat(chunks));
    },
  };
}
