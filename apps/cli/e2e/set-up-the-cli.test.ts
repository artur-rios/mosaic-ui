import { chmod, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { assertBuilt, executable, mosaic, mosaicInTerminal, temporaryFolders } from './mosaic';

// UC-70 through the built executable, on a vault kept in a folder. A full CLI made the vault there, with an issue
// project and a normal one, and adds an agent device given the issue project; a fresh CLI joins as that agent with
// `mosaic init` alone, without a terminal (step 2, FR-CL-10), and works there: the Today dashboard, the project's issues,
// a comment. A start of an id shorter than 8 characters is refused naming the rule (FR-CL-05), and so is a path two
// Trash entries share, listing both. Another project is refused as the agent's rule, exit 8 (AF-04). Every command
// has its help, `mosaic help <command> <subcommand>` included. Without a keychain, init exits 5 naming the key file
// opt-in, and with it joins as a full device with the passphrase (AF-01).

const PASSPHRASE = 'correct horse battery staple';

const folders = temporaryFolders();

beforeAll(assertBuilt);
afterEach(folders.removeAll);

interface Cli {
  home: string;
  env: Record<string, string>;
  run: (args: string[], input?: string) => ReturnType<typeof mosaic>;
}

/** A CLI never set up, with its own data folder and its keys in a key file. */
async function freshCli(env: Record<string, string> = { MOSAIC_CLI_KEY_FILE: '1' }, alone?: string): Promise<Cli> {
  const home = await folders.make();
  const own = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), ...env };
  return {
    home,
    env: own,
    run: (args, input) =>
      mosaic([...args, '--json', '--no-input'], home, {
        env: own,
        ...(alone === undefined ? {} : { executable: alone }),
        ...(input === undefined ? {} : { input }),
      }),
  };
}

/** The error a command ended with: the last line of stderr. */
function errorOf(stderr: string): { code?: string; message?: string; matches?: unknown[] } {
  const line = stderr.trim().split('\n').pop() ?? '{}';
  return (JSON.parse(line) as { error?: { code?: string; message?: string; matches?: unknown[] } }).error ?? {};
}

/** The folder, and the full CLI that made the vault there. */
async function vaultInAFolder() {
  const remote = await folders.make();
  const full = await freshCli();
  const init = await full.run(
    ['init', '--keep', 'folder', '--folder', remote, '--passphrase-stdin', '--yes'],
    PASSPHRASE,
  );
  expect(init.exitCode, init.stderr).toBe(0);
  return { remote, full };
}

describe('setting up the CLI (UC-70)', () => {
  it('given an agent device added on a full CLI, when a fresh CLI joins with init alone, then it works in its project only, ids are taken by 8 characters and help is everywhere', async () => {
    // Arrange
    const { remote, full } = await vaultInAFolder();
    const made = await full.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app']);
    expect(made.exitCode, made.stderr).toBe(0);
    const projectId = (JSON.parse(made.stdout) as { project: { id: string } }).project.id;
    expect((await full.run(['project', 'create', '--kind', 'normal', 'Home', '--key', 'home'])).exitCode).toBe(0);
    expect((await full.run(['issue', 'create', 'app', '--title', 'Fix the login'])).exitCode).toBe(0);
    const agent = await freshCli();
    const adding = mosaicInTerminal(['device', 'add', '--kind', 'agent', '--project', projectId], full.home, {
      env: full.env,
    });
    const code = (await adding.waitFor(/type ([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\./u))[1] ?? '';

    // Act
    const joining = agent.run([
      'init',
      '--keep',
      'folder',
      '--folder',
      remote,
      '--pair-code',
      code,
      '--name',
      'Build agent',
    ]);
    await adding.waitFor(/Approve this device\? \[y\/N\]/u);
    adding.type('y\n');
    const [added, joined] = await Promise.all([adding.done, joining]);
    const today = await agent.run(['today']);
    const issues = await agent.run(['issue', 'list', '--project', 'app']);
    const commented = await agent.run(['issue', 'comment', 'app#1', 'I can take this.']);
    const issueId = (JSON.parse(issues.stdout) as { issues: { id: string }[] }).issues[0]?.id ?? '';
    const short = await agent.run(['issue', 'show', issueId.slice(0, 6)]);
    const byPrefix = await agent.run(['issue', 'show', issueId.slice(0, 8)]);
    const other = await agent.run(['task', 'list', '--project', 'home']);

    // Assert
    expect(added.exitCode, added.output).toBe(0);
    expect(joined.exitCode, joined.stderr).toBe(0);
    expect(JSON.parse(joined.stdout)).toMatchObject({
      keeping: { kind: 'folder', path: remote },
      joined: true,
      paired: { deviceKind: 'Agent' },
    });
    expect(today.exitCode, today.stderr).toBe(0);
    expect(issues.exitCode, issues.stderr).toBe(0);
    expect(JSON.parse(issues.stdout)).toMatchObject({
      issues: [{ reference: 'app#1', title: 'Fix the login' }],
      outOfDate: false,
    });
    expect(commented.exitCode, commented.stderr).toBe(0);
    expect(short.exitCode).toBe(2);
    expect(errorOf(short.stderr)).toMatchObject({ code: 'id-prefix-too-short' });
    expect(errorOf(short.stderr).message).toContain('8');
    expect(byPrefix.exitCode, byPrefix.stderr).toBe(0);
    expect(JSON.parse(byPrefix.stdout)).toMatchObject({ issue: { reference: 'app#1' } });
    expect(other.exitCode).toBe(8);
    expect(errorOf(other.stderr)).toMatchObject({ code: 'agent-device-refused' });
    expect(errorOf(other.stderr).message).toContain("not one of this agent device's projects");
    expect(errorOf(other.stderr).message).not.toMatch(/not found/iu);
  });

  it('given two notes deleted from the same path, when the full CLI restores that path, then it is refused listing both entries', async () => {
    // Arrange
    const { full } = await vaultInAFolder();
    for (const text of ['first', 'second']) {
      expect((await full.run(['note', 'create', 'Draft'])).exitCode).toBe(0);
      expect((await full.run(['note', 'edit', 'Draft', '--stdin'], text)).exitCode).toBe(0);
      expect((await full.run(['note', 'delete', 'Draft'])).exitCode).toBe(0);
    }

    // Act
    const restored = await full.run(['trash', 'restore', 'Draft.md']);

    // Assert
    expect(restored.exitCode).toBe(2);
    const error = errorOf(restored.stderr);
    expect(error.code).toBe('trash-entry-ambiguous');
    expect(error.matches).toEqual([
      { id: expect.any(String) as unknown, kind: 'note', title: 'Draft.md' },
      { id: expect.any(String) as unknown, kind: 'note', title: 'Draft.md' },
    ]);
    const [first, second] = error.matches as { id: string }[];
    expect(first?.id).not.toBe(second?.id);
  });

  it('given any command, when its help is asked either way, then it is the same, with its JSON shape and examples', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const asHelp = await mosaic(['help', 'issue', 'comment'], home);
    const asOption = await mosaic(['issue', 'comment', '--help'], home);
    const group = await mosaic(['help', 'diagram'], home);

    // Assert
    expect(asHelp.exitCode).toBe(0);
    expect(asHelp.stdout).toBe(asOption.stdout);
    expect(asHelp.stdout).toMatch(/^Usage: mosaic issue comment/u);
    expect(asHelp.stdout).toContain('JSON (--json):');
    expect(asHelp.stdout).toContain('Examples:');
    expect(group.stdout).toContain('export');
  });

  it('given no keychain, when init joins without the key file opt-in, then it exits 5 naming it; with it, it joins as a full device (AF-01)', async () => {
    // Arrange
    const { remote } = await vaultInAFolder();
    const keychainless = join(await folders.make(), 'mosaic');
    // Without its add-on beside it, the executable has no keychain on any machine.
    await copyFile(executable, keychainless);
    await chmod(keychainless, 0o755);
    const without = await freshCli({}, keychainless);
    const opted = await freshCli({ MOSAIC_CLI_KEY_FILE: '1' }, keychainless);
    const joining = ['init', '--keep', 'folder', '--folder', remote, '--passphrase-stdin'];

    // Act
    const refused = await without.run(joining, PASSPHRASE);
    const joined = await opted.run(joining, PASSPHRASE);
    const tasks = await opted.run(['task', 'list']);

    // Assert
    expect(refused.exitCode).toBe(5);
    expect(errorOf(refused.stderr).message).toContain('MOSAIC_CLI_KEY_FILE=1');
    expect(joined.exitCode, joined.stderr).toBe(0);
    expect(JSON.parse(joined.stdout)).toMatchObject({ keeping: { kind: 'folder' }, joined: true });
    expect(joined.stderr).toContain('"code":"key-file"');
    expect(tasks.exitCode, tasks.stderr).toBe(0);
  });
});
