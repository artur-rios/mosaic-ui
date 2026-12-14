import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-24 through the built executable: one CLI of the account pins a note with `mosaic note pin`, and a second CLI of
// the account lists it with `mosaic note pinned` after its sync. The pin follows the note when the first renames it.
// The second unpins it, and the first lists nothing; pinning again and then deleting the note's file from the vault
// folder, as another app would, removes its pin on both (AF-02). Neither prints a note's text.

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

test('given two CLIs of a vault, when one pins a note, renames it and the other unpins it, then each lists the pins every device left', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  const on = (cli: { home: string; env: Record<string, string> }) => (args: string[]) =>
    mosaic([...args, '--json', '--no-input'], cli.home, { env: cli.env });
  const one = on(first);
  const two = on(second);
  expect((await one(['note', 'create', 'Plan', '--folder', 'Work'])).exitCode).toBe(0);
  expect((await one(['note', 'create', 'Idea'])).exitCode).toBe(0);

  // Act
  const pinned = await one(['note', 'pin', 'work/plan']);
  const listedThere = await two(['note', 'pinned']);
  const renamed = await one(['note', 'rename', 'Work/Plan', 'Roadmap']);
  const followed = await two(['note', 'pinned']);
  const unpinned = await two(['note', 'unpin', 'Work/Roadmap']);
  const listedHere = await one(['note', 'pinned']);
  const again = await one(['note', 'pin', 'Idea']);
  await rm(join(first.vault, 'Idea.md'));
  const afterDelete = await one(['note', 'pinned']);
  const afterDeleteThere = await two(['note', 'pinned']);

  // Assert
  const { itemId } = JSON.parse(pinned.stdout) as { itemId: string };
  expect(JSON.parse(pinned.stdout)).toEqual({
    itemId,
    path: 'Work/Plan.md',
    pinned: true,
    changed: true,
    synced: true,
  });
  expect(JSON.parse(listedThere.stdout)).toEqual({
    notes: [{ itemId, path: 'Work/Plan.md', title: 'Plan' }],
    outOfDate: false,
  });
  expect(renamed.exitCode).toBe(0);
  expect(JSON.parse(followed.stdout)).toEqual({
    notes: [{ itemId, path: 'Work/Roadmap.md', title: 'Roadmap' }],
    outOfDate: false,
  });
  expect(JSON.parse(unpinned.stdout)).toEqual({
    itemId,
    path: 'Work/Roadmap.md',
    pinned: false,
    changed: true,
    synced: true,
  });
  expect(JSON.parse(listedHere.stdout)).toEqual({ notes: [], outOfDate: false });
  expect(JSON.parse(again.stdout)).toMatchObject({ path: 'Idea.md', pinned: true, synced: true });
  expect(JSON.parse(afterDelete.stdout)).toEqual({ notes: [], outOfDate: false });
  expect(JSON.parse(afterDeleteThere.stdout)).toEqual({ notes: [], outOfDate: false });
  const results = [pinned, listedThere, renamed, followed, unpinned, listedHere, again, afterDelete, afterDeleteThere];
  for (const result of results) {
    expect(result.exitCode).toBe(0);
  }
});
