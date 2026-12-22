import { randomUUID } from 'node:crypto';
import { chmod, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, mosaicInTerminal, temporaryFolders } from '../mosaic';

// UC-19 AF-03 through the built executable: one CLI of the account writes a note with `mosaic note edit`, its text
// from standard input and then from $EDITOR at a terminal (a script standing in for an editor). The note's CRLF line
// breaks stay CRLF though the editor appended an LF line (FR-NO-08), the editor's private copy is readable by its user
// only and gone afterwards, the same text again saves nothing, and --no-input without --from or --stdin exits 2 naming
// them (FR-CL-10). A second CLI of the account syncs and has the note byte for byte. The note's text is never in what
// the commands print.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function unlockedCli(email: string) {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${PASSPHRASE}\n`,
  });
  expect(unlock.exitCode).toBe(0);
  return { home, env, vault: join(home, 'data', 'vault') };
}

function errorOf(stderr: string): unknown {
  return JSON.parse(stderr.trim().split('\n').at(-1) ?? '');
}

test('given two CLIs of a vault, when one writes a note from standard input and in $EDITOR, then only its edits are new and the other has it byte for byte after a sync (AF-03)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  const editor = join(first.home, 'editor.sh');
  await writeFile(
    editor,
    [
      '#!/bin/sh',
      'stat -c %a "$1" > "$HOME/mode"',
      'printf %s "$1" > "$HOME/copy"',
      'printf \'eggs\\n\' >> "$1"',
      '',
    ].join('\n'),
  );
  await chmod(editor, 0o700);
  expect((await mosaic(['note', 'create', 'Groceries', '--json'], first.home, { env: first.env })).exitCode).toBe(0);

  // Act
  const fromStdin = await mosaic(['note', 'edit', 'groceries', '--stdin', '--json', '--no-input'], first.home, {
    env: first.env,
    input: '# List\r\nmilk\r\n',
  });
  const inEditor = mosaicInTerminal(['note', 'edit', 'Groceries.md', '--json'], first.home, {
    env: { ...first.env, EDITOR: editor },
  });
  const edited = await inEditor.done;
  const same = await mosaic(['note', 'edit', 'Groceries', '--stdin', '--json', '--no-input'], first.home, {
    env: first.env,
    input: '# List\nmilk\neggs\n',
  });
  const noInput = await mosaic(['note', 'edit', 'Groceries', '--json', '--no-input'], first.home, {
    env: { ...first.env, EDITOR: editor },
  });
  const synced = await mosaic(['sync', '--json', '--no-input'], second.home, { env: second.env });

  // Assert
  expect(fromStdin.exitCode).toBe(0);
  expect(JSON.parse(fromStdin.stdout)).toMatchObject({ path: 'Groceries.md', changed: true, synced: true });
  expect(edited.exitCode).toBe(0);
  expect(edited.output).toContain('"changed":true');
  expect((await readFile(join(first.home, 'mode'), 'utf8')).trim()).toBe('600');
  await expect(stat(await readFile(join(first.home, 'copy'), 'utf8'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(first.vault, 'Groceries.md'), 'utf8')).toBe('# List\r\nmilk\r\neggs\r\n');
  expect(same.exitCode).toBe(0);
  expect(JSON.parse(same.stdout)).toMatchObject({ changed: false, outcome: 'unchanged', synced: false });
  expect(noInput.exitCode).toBe(2);
  expect(errorOf(noInput.stderr)).toMatchObject({ error: { code: 'usage' } });
  expect(noInput.stderr).toContain('--stdin');
  expect(synced.exitCode).toBe(0);
  expect(await readFile(join(second.vault, 'Groceries.md'), 'utf8')).toBe('# List\r\nmilk\r\neggs\r\n');
  const printed = [fromStdin, same, noInput, synced].map((result) => result.stdout + result.stderr).join('');
  expect(printed + edited.output).not.toMatch(/milk|eggs/u);
});
