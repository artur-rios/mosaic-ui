import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { SECOND_ORIGIN, WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-55 through the built executable and two Mosaic servers: a vault kept on this computer moves to the first server,
// with a passphrase and a recovery key printed once (step 2); another CLI joins it there. The vault then moves from the
// first server to the second (steps 1 to 4): the other CLI's sync exits 10 naming the new address, and it follows the
// move there with the keys it holds (step 5). Moved back to a computer of its own (AF-05), the other CLI keeps a copy. A
// vault moved to an account that holds one already is refused before anything is sent (AF-01). Each CLI keeps its data
// through `mosaic init`, never through MOSAIC_CLI_SERVER_URL, which would outlast a move.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

async function cli() {
  const home = await folders.make();
  return { home, env: { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' } };
}

type Cli = Awaited<ReturnType<typeof cli>>;

function run(at: Cli, args: string[], input?: string) {
  return mosaic(args, at.home, { env: at.env, ...(input === undefined ? {} : { input }) });
}

/** A CLI keeping its vault on this computer, with one note in it. */
async function deviceOnlyCli(note: string) {
  const at = await cli();
  expect((await run(at, ['init', '--keep', 'device', '--json', '--no-input'])).exitCode).toBe(0);
  await writeFile(join(at.home, 'data', 'vault', `${note}.md`), `# ${note}\n`);
  return at;
}

/** A CLI of `email`'s account on `server`, holding the vault's keys. */
async function joinedCli(server: string, email: string) {
  const at = await cli();
  expect((await run(at, ['init', '--keep', 'server', '--server', server, '--json', '--no-input'])).exitCode).toBe(0);
  expect((await run(at, ['sign-in', '--no-input', '--email', email, '--password-stdin'], PASSWORD)).exitCode).toBe(0);
  const unlock = await run(at, ['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], `${PASSPHRASE}\n`);
  expect(unlock.exitCode).toBe(0);
  return at;
}

function moveTo(at: Cli, server: string, email: string, withPassphrase = false) {
  return run(
    at,
    [
      'move',
      '--keep',
      'server',
      '--server',
      server,
      '--email',
      email,
      '--password-stdin',
      ...(withPassphrase ? ['--passphrase-stdin'] : []),
      '--yes',
      '--json',
      '--no-input',
    ],
    withPassphrase ? `${PASSWORD}\n${PASSPHRASE}\n` : `${PASSWORD}\n`,
  );
}

test('given a vault on this computer, when it moves to a server, then to a second server, then the other CLI stops at exit 10 and follows it there (main flow, step 5)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const first = await deviceOnlyCli('Plans');

  // Act: this computer to the first server, with a passphrase and a recovery key (step 2).
  const toServer = await moveTo(first, WEB_ORIGIN, email, true);

  // Assert
  expect(toServer.exitCode).toBe(0);
  const moved = JSON.parse(toServer.stdout) as { keeping: unknown; items: number; recoveryKey: string };
  expect(moved.keeping).toEqual({ kind: 'server', url: WEB_ORIGIN });
  expect(moved.items).toBeGreaterThanOrEqual(2);
  expect(moved.recoveryKey).toMatch(/\S/u);
  expect(toServer.stderr).not.toContain(moved.recoveryKey);
  expect(JSON.parse(await readFile(join(first.home, 'data', 'keeping.json'), 'utf8'))).toEqual({
    kind: 'server',
    url: WEB_ORIGIN,
  });

  // Arrange: another CLI joins the vault on the first server.
  const second = await joinedCli(WEB_ORIGIN, email);
  expect((await run(second, ['sync', '--json', '--no-input'])).exitCode).toBe(0);
  expect(await readFile(join(second.home, 'data', 'vault', 'Plans.md'), 'utf8')).toBe('# Plans\n');

  // Act: the first server to the second (steps 1 to 4).
  const toSecond = await moveTo(first, SECOND_ORIGIN, email);
  const stopped = await run(second, ['sync', '--json', '--no-input']);

  // Assert: the other CLI stops, names where the vault went, and keeps its data.
  expect(toSecond.exitCode).toBe(0);
  expect(stopped.exitCode).toBe(10);
  expect(JSON.parse(stopped.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
    error: { code: 'vault-moved', message: expect.stringContaining(SECOND_ORIGIN) as unknown },
  });
  expect(await readFile(join(second.home, 'data', 'vault', 'Plans.md'), 'utf8')).toBe('# Plans\n');

  // Act: it follows the move (step 5), joining with the keys it holds.
  const follow = await run(
    second,
    ['move', 'follow', '--email', email, '--password-stdin', '--json', '--no-input'],
    `${PASSWORD}\n`,
  );
  // Its first sync there takes the vault in; a file written after it goes up with the next (UC-17).
  const joined = await run(second, ['sync', '--json', '--no-input']);
  await writeFile(join(second.home, 'data', 'vault', 'Ideas.md'), '# Ideas\n');
  const synced = await run(second, ['sync', '--json', '--no-input']);
  const firstSynced = await run(first, ['sync', '--json', '--no-input']);

  // Assert: both sync through the second server, and the change made after the move reaches the first CLI.
  expect(follow.exitCode, follow.stderr).toBe(0);
  expect(JSON.parse(follow.stdout)).toEqual({ keeping: { kind: 'server', url: SECOND_ORIGIN }, outcome: 'joined' });
  expect(joined.exitCode, joined.stderr).toBe(0);
  expect(synced.exitCode, synced.stderr).toBe(0);
  expect(JSON.parse(synced.stdout)).toMatchObject({ pushed: 1 });
  expect(firstSynced.exitCode, firstSynced.stderr).toBe(0);
  expect(await readFile(join(first.home, 'data', 'vault', 'Ideas.md'), 'utf8')).toBe('# Ideas\n');
});

test('given a vault on a server, when it moves to one computer, then the other CLI keeps a copy of its own (AF-05)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const first = await deviceOnlyCli('Plans');
  expect((await moveTo(first, WEB_ORIGIN, email, true)).exitCode).toBe(0);
  const second = await joinedCli(WEB_ORIGIN, email);
  expect((await run(second, ['sync', '--json', '--no-input'])).exitCode).toBe(0);

  // Act
  const toDevice = await run(first, ['move', '--keep', 'device', '--yes', '--json', '--no-input']);
  const stopped = await run(second, ['sync', '--json', '--no-input']);
  const kept = await run(second, ['move', 'follow', '--keep-copy', '--json', '--no-input']);
  const status = await run(second, ['sync', '--json', '--no-input']);

  // Assert
  expect(toDevice.exitCode).toBe(0);
  expect(JSON.parse(toDevice.stdout)).toMatchObject({ keeping: { kind: 'device' } });
  expect(stopped.exitCode).toBe(10);
  expect(stopped.stderr).toContain('and no longer syncs');
  expect(kept.exitCode).toBe(0);
  expect(JSON.parse(kept.stdout)).toEqual({ keeping: { kind: 'device' }, outcome: 'kept-copy' });
  // Kept on this computer only, it does not sync, and its note is still there.
  expect(status.exitCode).toBe(3);
  expect(await readFile(join(second.home, 'data', 'vault', 'Plans.md'), 'utf8')).toBe('# Plans\n');
});

test('given an account that holds a vault already, when a vault moves there, then it exits 8 before anything is sent (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  expect((await moveTo(await deviceOnlyCli('Plans'), WEB_ORIGIN, email, true)).exitCode).toBe(0);
  const other = await deviceOnlyCli('Other');

  // Act
  const refused = await moveTo(other, WEB_ORIGIN, email, true);

  // Assert
  expect(refused.exitCode).toBe(8);
  expect(refused.stderr).toContain('vault-exists-there');
  expect(JSON.parse(await readFile(join(other.home, 'data', 'keeping.json'), 'utf8'))).toEqual({ kind: 'device' });
});
