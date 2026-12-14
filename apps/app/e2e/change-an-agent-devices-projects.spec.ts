import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { assertBuilt, mosaic, mosaicInTerminal, temporaryFolders } from '../../cli/e2e/mosaic';
import { oneDevice, PASSPHRASE } from './support/notes';
import { WEB_ORIGIN } from './support/web-origin';

// UC-60 through the web app, mosaic-api and the fake Heimdall: a browser device made the vault, a CLI of the account
// unlocked it and made two projects with a task in each, and paired an agent CLI given one of them. From the account's
// devices, the browser shows the agent's projects by name, gives it the other project, which the agent reads whole at
// its next sync, its older task included, and then takes the first away: the server no longer sends it, its key is
// replaced at once with the progress said, and the agent drops the project at its next sync and refuses to work in it.
// Unchecking every project offers to remove the device instead, and declining changes nothing (AF-01).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 240_000 });

const PASSWORD = 'correct horse battery';
/** The browser reads what the CLI made at its next sync, which the hub's change starts. */
const LIVE = { timeout: 30_000 };
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

interface Cli {
  home: string;
  env: Record<string, string>;
  run: (args: string[]) => ReturnType<typeof mosaic>;
}

async function cliHome(): Promise<Cli> {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  return { home, env, run: (args) => mosaic([...args, '--json', '--no-input'], home, { env }) };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function fullCli(email: string): Promise<Cli> {
  const cli = await cliHome();
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], cli.home, {
    env: cli.env,
    input: PASSWORD,
  });
  expect(signIn.exitCode, signIn.stderr).toBe(0);
  const unlock = await mosaic(['vault', 'unlock', '--no-input', '--passphrase-stdin'], cli.home, {
    env: cli.env,
    input: `${PASSPHRASE}\n`,
  });
  expect(unlock.exitCode, unlock.stderr).toBe(0);
  return cli;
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

/** The full CLI pairs a new CLI as an agent device given `projectId`, named Claude, and answers it. */
async function agentGiven(full: Cli, projectId: string): Promise<Cli> {
  const agent = await cliHome();
  const adding = mosaicInTerminal(['device', 'add', '--kind', 'agent', '--project', projectId, '--json'], full.home, {
    env: full.env,
  });
  const code = (await adding.waitFor(/type ([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\./u))[1] ?? '';
  const pairing = agent.run(['pair', '--code', code, '--name', 'Claude']);
  await adding.waitFor(/Approve this device\? \[y\/N\]/u);
  adding.type('y\n');
  const [added, paired] = await Promise.all([adding.done, pairing]);
  expect(added.exitCode, added.output).toBe(0);
  expect(paired.exitCode, paired.stderr).toBe(0);
  return agent;
}

/** The browser device, a full CLI with the projects Website and API, and an agent CLI given Website. */
async function agentOfTheAccount(page: Page) {
  const { email } = await oneDevice(page);
  const full = await fullCli(email);
  const website = await projectMade(full, 'Website', 'web', 'Draft the home page');
  await projectMade(full, 'API', 'api', 'Write the endpoints');
  const agent = await agentGiven(full, website);
  expect((await agent.run(['sync'])).exitCode).toBe(0);
  // The browser has the projects once its sync brought them.
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  const projects = page.getByRole('list', { name: 'Projects', exact: true });
  await expect(projects.getByRole('listitem', { name: 'API', exact: true })).toBeVisible(LIVE);
  await expect(projects.getByRole('listitem', { name: 'Website', exact: true })).toBeVisible(LIVE);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  return { full, agent };
}

function claude(page: Page) {
  return page.getByRole('list', { name: 'Devices' }).getByRole('listitem').filter({ hasText: 'Claude' });
}

/** Opens the change of Claude's projects, sets each project as `chosen` says, and saves. */
async function changeProjects(page: Page, chosen: Record<string, boolean>) {
  await claude(page).getByRole('button', { name: "Change Claude's projects" }).click();
  const dialog = page.getByRole('dialog', { name: "Claude's projects" });
  for (const [name, on] of Object.entries(chosen)) {
    await dialog.getByRole('checkbox', { name, exact: true }).setChecked(on);
  }
  await dialog.getByRole('button', { name: 'Save the projects' }).click();
}

test('given an agent device with one project, when the browser gives it another and takes the first, then it reads the older items of one and drops the other at its next sync (main flow)', async ({
  page,
}) => {
  // Arrange
  const { full, agent } = await agentOfTheAccount(page);
  await expect(claude(page)).toContainText('Website');
  expect(titlesOf((await agent.run(['task', 'list'])).stdout)).toEqual(['Draft the home page']);

  // Act
  await changeProjects(page, { API: true });
  const given = page.getByRole('status').filter({ hasText: "Claude's projects are changed." });
  await expect(given).toContainText('Given: API.');
  await given.getByRole('button', { name: 'Dismiss' }).click();
  const afterGiven = await agent.run(['task', 'list']);
  await changeProjects(page, { Website: false });
  const taken = page.getByRole('status').filter({ hasText: "Claude's projects are changed." });
  await expect(taken).toContainText('Taken away: Website.', LIVE);
  const synced = await agent.run(['sync']);
  const afterTaken = await agent.run(['task', 'list']);
  const refused = await agent.run(['task', 'list', '--project', 'web']);
  const fullStill = await full.run(['task', 'list']);

  // Assert
  // The project given is read whole at the next sync, its task made before the agent had it too.
  expect(titlesOf(afterGiven.stdout)).toEqual(['Draft the home page', 'Write the endpoints']);
  await expect(taken).toContainText('The key of Website is replaced, sealed only to the devices that keep it.');
  await expect(claude(page)).toContainText('API');
  await expect(claude(page)).not.toContainText('Website');
  // At its next sync the agent drops the project taken away, says so, and refuses to work in it.
  expect(synced.exitCode, synced.stderr).toBe(0);
  expect(synced.stderr).toContain('"code":"projects-taken-away"');
  expect(titlesOf(afterTaken.stdout)).toEqual(['Write the endpoints']);
  expect(refused.exitCode).toBe(8);
  expect(refused.stderr).toContain('a full device took it away');
  // The full CLI keeps both, the replaced key's successor taken at its sync.
  expect(fullStill.exitCode, fullStill.stderr).toBe(0);
  expect(titlesOf(fullStill.stdout)).toEqual(['Draft the home page', 'Write the endpoints']);
});

test('given an agent device with one project, when the browser unchecks it, then removing the device instead is offered, and declining changes nothing (AF-01)', async ({
  page,
}) => {
  // Arrange
  const { agent } = await agentOfTheAccount(page);

  // Act
  await changeProjects(page, { Website: false });
  const offer = page.getByRole('alertdialog', { name: 'Claude keeps at least one project' });
  await expect(offer).toContainText('Remove the device instead?');
  await offer.getByRole('button', { name: 'Keep its projects' }).click();
  const listed = await agent.run(['task', 'list']);

  // Assert
  await expect(offer).toBeHidden();
  await expect(claude(page)).toContainText('Website');
  expect(titlesOf(listed.stdout)).toEqual(['Draft the home page']);
});
