import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { assertBuilt, mosaic, mosaicInTerminal, temporaryFolders } from '../mosaic';

// UC-60 through the built executable, on a vault kept in a folder: a full CLI made the vault there, with two projects
// and a task in each, and paired an agent CLI given one of them. It gives the agent the other project with
// `mosaic device projects --add`, which then reads its older task at its next sync; it takes the first away with
// `--remove`, which replaces that project's key at once, and the agent drops the project at its next sync, says so, and
// refuses to work in it. Taking its last project without anybody to ask fails, exits 8 and changes nothing (AF-01).

const PASSPHRASE = 'correct horse battery staple';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

interface Cli {
  home: string;
  env: Record<string, string>;
  run: (args: string[], input?: string) => ReturnType<typeof mosaic>;
}

/** A CLI never set up, with its own data folder and key file under its own home. */
async function freshCli(): Promise<Cli> {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' };
  return {
    home,
    env,
    run: (args, input) =>
      mosaic([...args, '--json', '--no-input'], home, { env, ...(input === undefined ? {} : { input }) }),
  };
}

/** The error a command printed: the last line of stderr. */
function errorOf(stderr: string): { code?: string; message?: string } {
  const line = stderr.trim().split('\n').pop() ?? '{}';
  return (JSON.parse(line) as { error?: { code?: string; message?: string } }).error ?? {};
}

function titlesOf(stdout: string): string[] {
  return (JSON.parse(stdout) as { tasks: { title: string }[] }).tasks.map((task) => task.title).sort();
}

async function projectMade(cli: Cli, name: string, key: string, task: string): Promise<string> {
  const made = await cli.run(['project', 'create', '--kind', 'normal', name, '--key', key]);
  expect(made.exitCode, made.stderr).toBe(0);
  expect((await cli.run(['task', 'create', task, '--project', key])).exitCode).toBe(0);
  return (JSON.parse(made.stdout) as { project: { id: string } }).project.id;
}

/** The folder, the full CLI that made the vault there with two projects, and an agent CLI given the first. */
async function agentOnAFolder() {
  const remote = await folders.make();
  const full = await freshCli();
  const init = await full.run(
    ['init', '--keep', 'folder', '--folder', remote, '--passphrase-stdin', '--yes'],
    PASSPHRASE,
  );
  expect(init.exitCode, init.stderr).toBe(0);
  const website = await projectMade(full, 'Website', 'web', 'Draft the home page');
  await projectMade(full, 'API', 'api', 'Write the endpoints');
  const agent = await freshCli();
  expect((await agent.run(['init', '--keep', 'folder', '--folder', remote])).exitCode).toBe(0);
  const adding = mosaicInTerminal(['device', 'add', '--kind', 'agent', '--project', website, '--json'], full.home, {
    env: full.env,
  });
  const code = (await adding.waitFor(/type ([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\./u))[1] ?? '';
  const pairing = agent.run(['pair', '--code', code, '--name', 'Claude']);
  await adding.waitFor(/Approve this device\? \[y\/N\]/u);
  adding.type('y\n');
  const [added, paired] = await Promise.all([adding.done, pairing]);
  expect(added.exitCode, added.output).toBe(0);
  expect(paired.exitCode, paired.stderr).toBe(0);
  expect(JSON.parse(paired.stdout)).toMatchObject({ deviceKind: 'Agent' });
  const devices = JSON.parse((await full.run(['device', 'list'])).stdout) as {
    devices: { id: string; kind: string }[];
  };
  const agentId = devices.devices.find((device) => device.kind === 'Agent')?.id ?? '';
  expect((await agent.run(['sync'])).exitCode).toBe(0);
  return { full, agent, agentId };
}

test('given an agent CLI with one project, when a full CLI gives it another and takes the first, then it reads the older items of one and drops the other at its next sync (main flow)', async () => {
  // Arrange
  const { full, agent, agentId } = await agentOnAFolder();
  const before = await agent.run(['task', 'list']);

  // Act
  const given = await full.run(['device', 'projects', agentId, '--add', 'api']);
  const afterGiven = await agent.run(['task', 'list']);
  const taken = await full.run(['device', 'projects', agentId, '--remove', 'web']);
  const synced = await agent.run(['sync']);
  const afterTaken = await agent.run(['task', 'list']);
  const refused = await agent.run(['task', 'list', '--project', 'web']);
  const fullStill = await full.run(['task', 'list']);

  // Assert
  expect(titlesOf(before.stdout)).toEqual(['Draft the home page']);
  expect(given.exitCode, given.stderr).toBe(0);
  const givenReport = JSON.parse(given.stdout) as {
    deviceId: string;
    name: string;
    projects: { name: string; projectId: string | null }[];
    added: { name: string }[];
    removed: unknown[];
    keyReplacements: unknown[];
  };
  expect(givenReport).toMatchObject({ deviceId: agentId, name: 'Claude', removed: [], keyReplacements: [] });
  expect(givenReport.added.map((project) => project.name)).toEqual(['API']);
  expect(givenReport.projects.map((project) => project.name).sort()).toEqual(['API', 'Website']);
  // The project given is read whole at the next sync, its task made before the agent had it too.
  expect(titlesOf(afterGiven.stdout)).toEqual(['Draft the home page', 'Write the endpoints']);
  expect(taken.exitCode, taken.stderr).toBe(0);
  const report = JSON.parse(taken.stdout) as {
    projects: { name: string }[];
    removed: string[];
    keyReplacements: { state: string }[];
  };
  expect(report.projects.map((project) => project.name)).toEqual(['API']);
  expect(report.removed).toHaveLength(1);
  expect(report.keyReplacements).toEqual([{ keyId: expect.any(String) as unknown, state: 'replaced' }]);
  expect(taken.stderr).toContain('"code":"project-key-replacement-progress"');
  // At its next sync the agent drops the project taken away and says so, once.
  expect(synced.exitCode, synced.stderr).toBe(0);
  expect(synced.stderr).toContain('"code":"projects-taken-away"');
  expect(synced.stderr).toContain('Website');
  expect(titlesOf(afterTaken.stdout)).toEqual(['Write the endpoints']);
  expect(afterTaken.stderr).not.toContain('projects-taken-away');
  expect(refused.exitCode).toBe(8);
  expect(errorOf(refused.stderr).code).toBe('agent-device-refused');
  expect(errorOf(refused.stderr).message).toContain('a full device took it away');
  // The full device keeps both, under the replaced key.
  expect(titlesOf(fullStill.stdout)).toEqual(['Draft the home page', 'Write the endpoints']);
});

test('given an agent CLI with one project, when a full CLI takes it without anybody to ask, then it fails, exits 8 and changes nothing (AF-01)', async () => {
  // Arrange
  const { full, agent, agentId } = await agentOnAFolder();

  // Act
  const taken = await full.run(['device', 'projects', agentId, '--remove', 'web']);
  const synced = await agent.run(['sync']);
  const listed = await agent.run(['task', 'list']);

  // Assert
  expect(taken.exitCode).toBe(8);
  expect(errorOf(taken.stderr).code).toBe('agent-last-project');
  expect(synced.exitCode).toBe(0);
  expect(titlesOf(listed.stdout)).toEqual(['Draft the home page']);
});
