import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { assertBuilt, mosaic, temporaryFolders } from './mosaic';

const folders = temporaryFolders();

/**
 * A CLI set up to keep its vault through a server (UC-54), and signed out of it: its data folder holds the answer
 * `mosaic init` keeps, and nothing else.
 */
async function signedOut(dataDir: string): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'keeping.json'), '{"kind":"server","url":"http://127.0.0.1:9"}\n');
}
const { version } = JSON.parse(await readFile(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
  version: string;
};

beforeAll(assertBuilt);
afterEach(folders.removeAll);

describe('the mosaic executable', () => {
  it('given --version, when run, then prints the version and exits 0', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const result = await mosaic(['--version'], home);

    // Assert
    expect(result).toEqual({ exitCode: 0, stdout: `${version}\n`, stderr: '' });
  });

  it('given --help, when run, then prints the usage with its commands and options and exits 0', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const result = await mosaic(['--help'], home);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic [options] [command]');
    expect(result.stdout).toContain('about');
    expect(result.stdout).toContain('--json');
    expect(result.stderr).toBe('');
  });

  it('given a new data folder, when about --json runs, then creates it, applies the migrations and reports them', async () => {
    // Arrange
    const home = await folders.make();
    const dataDir = join(home, 'data');

    // Act
    const result = await mosaic(['about', '--json'], home, { env: { MOSAIC_CLI_DATA_DIR: dataDir } });

    // Assert
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(report).toMatchObject({ version, dataDir });
    expect(report.schemaVersion).toBeGreaterThanOrEqual(1);
    expect(report.migrationsApplied).toBe(report.schemaVersion);
    expect(report.server === null || typeof report.server === 'string').toBe(true);
    expect((await stat(join(dataDir, 'mosaic.db'))).isFile()).toBe(true);
    expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
  });

  it('given a data folder already opened, when about --json runs again, then finds the migrations applied', async () => {
    // Arrange
    const home = await folders.make();
    const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data') };
    const first = JSON.parse((await mosaic(['about', '--json'], home, { env })).stdout) as Record<string, unknown>;

    // Act
    const result = await mosaic(['about', '--json'], home, { env });

    // Assert
    expect(result.exitCode).toBe(0);
    const second = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(second.migrationsApplied).toBe(0);
    expect(second.schemaVersion).toBe(first.schemaVersion);
  });

  it('given no MOSAIC_CLI_DATA_DIR, when about --json runs, then uses the XDG data folder', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const result = await mosaic(['about', '--json'], home, { env: { XDG_DATA_HOME: join(home, 'xdg') } });

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ dataDir: join(home, 'xdg', 'mosaic-cli') });
  });

  it('given about without --json, when run, then prints its report as text', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const result = await mosaic(['about'], home, { env: { MOSAIC_CLI_DATA_DIR: join(home, 'data') } });

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`mosaic ${version}`);
    expect(result.stdout).toContain(`Data folder:    ${join(home, 'data')}`);
  });

  it('given an unknown command with --json, when run, then prints the usage error as JSON and exits 2', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const result = await mosaic(['frobnicate', '--json'], home);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({ error: { code: 'usage', message: "unknown command 'frobnicate'" } });
  });

  it('given a data folder that is a file, when about --json runs, then prints the error as JSON and exits 4', async () => {
    // Arrange
    const home = await folders.make();
    const dataDir = join(home, 'not-a-folder');
    await writeFile(dataDir, 'a file');

    // Act
    const result = await mosaic(['about', '--json'], home, { env: { MOSAIC_CLI_DATA_DIR: dataDir } });

    // Assert
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'data-folder-unusable', message: `The data folder ${dataDir} cannot be used.` },
    });
  });

  it('given sign-in --no-input without an email, when run, then fails naming --email without waiting and exits 2', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };

    // Act
    const result = await mosaic(['sign-in', '--json', '--no-input'], home, { env });

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('{"error":{"code":"usage","message":"The email is missing: pass --email."}}');
  });

  it('given a build without a Google client, as CI builds it, when sign-in --google runs, then fails naming the password sign-in and exits 1', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };

    // Act
    const result = await mosaic(['sign-in', '--json', '--google'], home, { env });

    // Assert
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(
      '{"error":{"code":"google-not-configured","message":"This CLI was built without a Google client: sign in with --email and a password instead."}}',
    );
  });

  it('given sign-in to a server that does not answer, when run, then says so and exits 6', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };

    // Act
    const result = await mosaic(['sign-in', '--json', '--email', 'ada@example.com', '--password-stdin'], home, {
      env,
      input: 'an old password\n',
    });

    // Assert
    expect(result.exitCode).toBe(6);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('"code":"remote-unavailable"');
  });

  it("given a templates folder in the vault folder, when note templates-folder and note templates run, then the device's templates are listed (UC-18)", async () => {
    // Arrange
    const home = await folders.make();
    const dataDir = join(home, 'data');
    await mkdir(join(dataDir, 'vault', 'Templates'), { recursive: true });
    await writeFile(join(dataDir, 'vault', 'Templates', 'Weekly.md'), '# Week\n');
    const env = { MOSAIC_CLI_DATA_DIR: dataDir };

    // Act
    const set = await mosaic(['note', 'templates-folder', 'Templates', '--json'], home, { env });
    const listed = await mosaic(['note', 'templates', '--json'], home, { env });

    // Assert
    expect(set).toMatchObject({ exitCode: 0, stdout: '{"folder":"Templates"}\n' });
    expect(listed).toMatchObject({ exitCode: 0, stdout: '{"folder":"Templates","templates":["Weekly"]}\n' });
  });

  it('given a signed-out CLI, when note create runs, then asks to sign in and exits 7 without writing the note', async () => {
    // Arrange
    const home = await folders.make();
    const dataDir = join(home, 'data');
    const env = { MOSAIC_CLI_DATA_DIR: dataDir, MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9' };
    await signedOut(dataDir);

    // Act
    const result = await mosaic(['note', 'create', 'Idea', '--json'], home, { env });

    // Assert
    expect(result.exitCode).toBe(7);
    expect(result.stderr).toContain('"code":"not-signed-in"');
    await expect(stat(join(dataDir, 'vault', 'Idea.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('given a signed-out CLI, when note links and note backlinks run, then they ask to sign in and exit 7 (UC-21)', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };
    await signedOut(env.MOSAIC_CLI_DATA_DIR);

    // Act
    const links = await mosaic(['note', 'links', 'Idea', '--json'], home, { env });
    const backlinks = await mosaic(['note', 'backlinks', 'Idea', '--json'], home, { env });

    // Assert
    expect([links.exitCode, backlinks.exitCode]).toEqual([7, 7]);
    expect(links.stderr).toContain('"code":"not-signed-in"');
    expect(backlinks.stderr).toContain('"code":"not-signed-in"');
  });

  it('given a signed-out CLI, when task create and task list run, then they ask to sign in and exit 7 (UC-32)', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };
    await signedOut(env.MOSAIC_CLI_DATA_DIR);

    // Act
    const created = await mosaic(
      ['task', 'create', 'Call the bank', '--tag', 'home', '--tag', 'calls', '--estimate', '2', '--json'],
      home,
      { env },
    );
    const listed = await mosaic(['task', 'list', '--json'], home, { env });

    // Assert
    expect([created.exitCode, listed.exitCode]).toEqual([7, 7]);
    expect(created.stderr).toContain('"code":"not-signed-in"');
    expect(listed.stderr).toContain('"code":"not-signed-in"');
  });

  it('given a signed-out CLI, when issue create runs, then it asks to sign in and exits 7; without --title it is a usage error, exit 2 (UC-61)', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };
    await signedOut(env.MOSAIC_CLI_DATA_DIR);

    // Act
    const created = await mosaic(['issue', 'create', 'app', '--title', 'Fix the login', '--json'], home, { env });
    const untitled = await mosaic(['issue', 'create', 'app', '--json'], home, { env });

    // Assert
    expect([created.exitCode, untitled.exitCode]).toEqual([7, 2]);
    expect(created.stderr).toContain('"code":"not-signed-in"');
    expect(untitled.stderr).toContain('"code":"usage"');
    expect(untitled.stderr).toContain('--title');
  });

  it('given a signed-out CLI, when issue edit and show run, then they ask to sign in and exit 7; edit with no change is a usage error, exit 2 (UC-62)', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };
    await signedOut(env.MOSAIC_CLI_DATA_DIR);

    // Act
    const edited = await mosaic(['issue', 'edit', 'app#12', '--project', 'web', '--json'], home, { env });
    const shown = await mosaic(['issue', 'show', 'app#12', '--json'], home, { env });
    const unchanged = await mosaic(['issue', 'edit', 'app#12', '--json'], home, { env });

    // Assert
    expect([edited.exitCode, shown.exitCode, unchanged.exitCode]).toEqual([7, 7, 2]);
    expect(edited.stderr).toContain('"code":"not-signed-in"');
    expect(shown.stderr).toContain('"code":"not-signed-in"');
    expect(unchanged.stderr).toContain('"code":"usage"');
  });

  it('given a signed-out CLI, when issue comment runs, then it asks to sign in and exits 7; without its text it is a usage error, exit 2 (UC-64)', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };
    await signedOut(env.MOSAIC_CLI_DATA_DIR);

    // Act
    const written = await mosaic(['issue', 'comment', 'app#1', 'Looks good', '--json'], home, { env });
    const untold = await mosaic(['issue', 'comment', 'app#1', '--json', '--no-input'], home, { env });

    // Assert
    expect([written.exitCode, untold.exitCode]).toEqual([7, 2]);
    expect(written.stderr).toContain('"code":"not-signed-in"');
    expect(untold.stderr).toContain('"code":"usage"');
    expect(untold.stderr).toContain('--body-file');
  });

  it('given a signed-out CLI, when milestone list runs, then it asks to sign in and exits 7; edit without a change is a usage error, exit 2 (UC-65)', async () => {
    // Arrange
    const home = await folders.make();
    const env = {
      MOSAIC_CLI_DATA_DIR: join(home, 'data'),
      MOSAIC_CLI_KEY_FILE: '1',
      MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
    };
    await signedOut(env.MOSAIC_CLI_DATA_DIR);

    // Act
    const listed = await mosaic(['milestone', 'list', 'app', '--json'], home, { env });
    const unchanged = await mosaic(['milestone', 'edit', 'app', 'Beta', '--json'], home, { env });

    // Assert
    expect([listed.exitCode, unchanged.exitCode]).toEqual([7, 2]);
    expect(listed.stderr).toContain('"code":"not-signed-in"');
    expect(unchanged.stderr).toContain('"code":"usage"');
  });

  it('given --description and --description-file, when task create runs, then it is a usage error and exits 2 (UC-32)', async () => {
    // Arrange
    const home = await folders.make();
    const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' };

    // Act
    const result = await mosaic(
      ['task', 'create', 'Call', '--description', 'a', '--description-file', 'notes.md', '--json'],
      home,
      { env },
    );

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('"code":"usage"');
  });
});
