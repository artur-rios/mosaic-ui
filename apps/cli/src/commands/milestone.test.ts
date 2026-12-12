import {
  AgentKeyStore,
  BOARD_COLUMN_KIND,
  DeviceSessionStore,
  ISSUE_COUNTER_KIND,
  loadOrCreateDeviceKeys,
  PROJECT_KIND,
  RemoteUnavailableError,
  SessionEndedError,
  VaultKeyStore,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
  type AccountDevice,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemorySecureStorage,
  MemoryVaultStore,
  PROJECT_A_KEY_ID,
  unlockedVault,
  type UnlockedVault,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import { closeIssue, createIssue, editIssue, reopenIssue, showIssue } from './issue';
import {
  closeMilestone,
  createMilestone,
  deleteMilestone,
  editMilestone,
  formatMilestoneChanged,
  formatMilestoneDeleted,
  formatMilestones,
  listMilestones,
  reopenMilestone,
} from './milestone';
import { createProject, deleteProject } from './project';
import { openSync } from './sync';
import { today } from './today';
import { deleteFromTrash, formatTrash, formatTrashRestored, listTrash, restoreFromTrash } from './trash';

// UC-65 in the CLI (FR-IS-07 to FR-IS-11, FR-CL-02, FR-CL-03): `mosaic milestone list` shows an issue project's
// milestones with their state, due date and progress; `create`, `edit`, `close`, `reopen` and `delete` change them, a
// milestone given by its project and its title, ignoring case, or its id; `mosaic issue create` and `edit` set an issue's
// milestone; `mosaic trash` lists and restores a deleted one; `mosaic today` lists the open ones due. An agent device
// manages its projects' milestones but deletes none: refused naming the rule, exit 8 (AF-03).

const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, name: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name,
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-12T10:00:00Z'),
    lastActiveAt: new Date('2026-12-12T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A CLI of `vault` named `name`: a session, the vault's keys (or an agent's, of PROJECT_A_KEY_ID), its records. */
async function cliOf(vault: UnlockedVault, name: string, { agent = false }: { agent?: boolean } = {}) {
  const id = crypto.randomUUID();
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (agent) {
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no project key');
    }
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  vault.remote.addDevice(listed(id, name, keys.signingPublicKey, agent));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const services = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  return { id, services };
}

const quiet = () => undefined;

/** A laptop holding the issue project Mosaic app (`app`) under PROJECT_A_KEY_ID with app#1 Fix the login, uploaded. */
async function withIssue() {
  const vault = await unlockedVault();
  const laptop = await cliOf(vault, 'Laptop');
  const opened = await openSync(laptop.services, quiet);
  const project = await opened.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeProjectRecord(
      { kind: 'Issue', name: 'Mosaic app', key: 'app', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
      1,
    ),
  });
  for (const [position, name] of ['To do', 'Closed'].entries()) {
    await opened.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
    });
  }
  await opened.engine.save({
    kind: ISSUE_COUNTER_KIND,
    name: ISSUE_COUNTER_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeIssueCounterRecord({ project: project.itemId, nextNumber: 1 }, 1),
  });
  await opened.engine.sync();
  opened.close();
  await createIssue(laptop.services, quiet, { project: 'app', title: 'Fix the login', draft: false, input: false });
  return { vault, laptop };
}

async function codeOf(promise: Promise<unknown>): Promise<{ code: unknown; message: unknown; exit: number }> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  const { code, message } = error as { code?: unknown; message?: unknown };
  return { code, message, exit: exitCodeFor(typeof code === 'string' ? code : '') };
}

describe('mosaic milestone list, create, close and reopen (UC-65 steps 1 to 3, FR-IS-07, FR-IS-09, FR-IS-10)', () => {
  it('given milestones and issues, when listed, then the open come first by due date, each with its progress, none being "No issues" (AF-04)', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Later' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Launch', due: '2027-03-01' });
    const beta = await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta', due: '2027-01-15' });
    await createIssue(laptop.services, quiet, {
      project: 'app',
      title: 'Dark mode',
      milestone: 'beta',
      draft: false,
      input: false,
    });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });
    await closeIssue(laptop.services, quiet, { issue: 'app#2', notPlanned: false });

    // Act
    const report = await listMilestones(laptop.services, quiet, { project: 'app' });

    // Assert
    expect(report.milestones.map((each) => [each.title, each.dueDate, each.progress])).toEqual([
      ['Beta', '2027-01-15', { closed: 1, total: 2 }],
      ['Launch', '2027-03-01', { closed: 0, total: 0 }],
      ['Later', null, { closed: 0, total: 0 }],
    ]);
    expect(formatMilestones(report)).toBe(
      [
        'Milestones of Mosaic app (key app):',
        `  ${beta.milestone.id.slice(0, 8)}  open  due 2027-01-15  1 of 2 issues closed  Beta`,
        `  ${report.milestones[1]?.id.slice(0, 8) ?? ''}  open  due 2027-03-01  No issues             Launch`,
        `  ${report.milestones[2]?.id.slice(0, 8) ?? ''}  open  no due date     No issues             Later`,
      ].join('\n'),
    );
  });

  it('given a milestone with a description from a file, when created, then it is open, uploaded, and another device lists it', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const phone = await cliOf(vault, 'Phone');
    const readFile = vi.fn<(path: string) => Promise<Uint8Array>>(() =>
      Promise.resolve(new TextEncoder().encode('# Beta\n\nThe first cut.\n')),
    );
    const services = { ...laptop.services, noteInput: { ...laptop.services.noteInput, readFile } };

    // Act
    const created = await createMilestone(services, quiet, {
      project: 'app',
      title: 'Beta',
      descriptionFile: 'beta.md',
      due: '2027-01-15',
    });
    const listed = await listMilestones(phone.services, quiet, { project: 'app' });

    // Assert
    expect(created).toMatchObject({
      action: 'created',
      changed: true,
      synced: true,
      milestone: {
        project: { key: 'app', name: 'Mosaic app' },
        title: 'Beta',
        description: '# Beta\n\nThe first cut.\n',
        dueDate: '2027-01-15',
        closed: false,
        closedAt: null,
        progress: { closed: 0, total: 0 },
      },
    });
    expect(formatMilestoneChanged(created)).toBe(
      'Created the milestone Beta in Mosaic app (key app), and uploaded it.',
    );
    expect(listed.milestones.map((each) => each.id)).toEqual([created.milestone.id]);
  });

  it('given a milestone with an open issue, when closed and reopened, then its issue is unchanged, and closing again changes nothing', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'beta', input: false });

    // Act
    const closed = await closeMilestone(laptop.services, quiet, { project: 'app', milestone: 'BETA' });
    const again = await closeMilestone(laptop.services, quiet, { project: 'app', milestone: 'Beta' });
    const issue = await showIssue(laptop.services, quiet, { issue: 'app#1' });
    const reopened = await reopenMilestone(laptop.services, quiet, { project: 'app', milestone: closed.milestone.id });

    // Assert
    expect(closed.milestone).toMatchObject({ closed: true, progress: { closed: 0, total: 1 } });
    expect(closed.milestone.closedAt).not.toBeNull();
    expect(formatMilestoneChanged(closed)).toBe('Closed the milestone Beta, 0 of 1 issue closed, and uploaded it.');
    expect(again.changed).toBe(false);
    expect(formatMilestoneChanged(again)).toBe('The milestone Beta is closed already.');
    expect(issue.issue).toMatchObject({ done: false, milestone: { title: 'Beta', closed: true } });
    expect(reopened).toMatchObject({ changed: true, milestone: { closed: false, closedAt: null } });
    expect(formatMilestoneChanged(reopened)).toBe('Reopened the milestone Beta, and uploaded it.');
  });

  it('given a milestone’s issue, when it is closed and reopened, then the progress follows at once (UC-63 AF-03)', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });

    // Act
    await closeIssue(laptop.services, quiet, { issue: 'app#1', notPlanned: true });
    const closed = await listMilestones(laptop.services, quiet, { project: 'app' });
    await reopenIssue(laptop.services, quiet, { issue: 'app#1' });
    const reopened = await listMilestones(laptop.services, quiet, { project: 'app' });

    // Assert
    expect(closed.milestones[0]?.progress).toEqual({ closed: 1, total: 1 });
    expect(reopened.milestones[0]?.progress).toEqual({ closed: 0, total: 1 });
  });

  it('given a milestone, when edited, then only what is given changes; its issues show its new title', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, {
      project: 'app',
      title: 'Beta',
      description: 'Cut',
      due: '2027-01-15',
    });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });

    // Act
    const edited = await editMilestone(laptop.services, quiet, {
      project: 'app',
      milestone: 'beta',
      title: 'Beta 1',
      due: null,
    });
    const issue = await showIssue(laptop.services, quiet, { issue: 'app#1' });

    // Assert
    expect(edited.milestone).toMatchObject({ title: 'Beta 1', description: 'Cut', dueDate: null });
    expect(formatMilestoneChanged(edited)).toBe(
      'Changed the milestone Beta 1 in Mosaic app (key app), and uploaded it.',
    );
    expect(issue.issue.milestone?.title).toBe('Beta 1');
  });

  it.each([
    ['a title another milestone has, ignoring case', { title: 'BETA' }, 'milestone-title-taken'],
    ['no title', { title: '  ' }, 'milestone-title-required'],
    ['a title over 200 characters', { title: 'x'.repeat(201) }, 'milestone-title-too-long'],
    ['a due date that is no day', { title: 'Gamma', due: '2027-13-01' }, 'milestone-date-invalid'],
  ])('given %s, when created, then it is refused as a usage error saying why (AF-01)', async (_case, given, code) => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });

    // Act
    const refused = await codeOf(createMilestone(laptop.services, quiet, { project: 'app', ...given }));

    // Assert
    expect(refused).toMatchObject({ code, exit: 2 });
    expect((await listMilestones(laptop.services, quiet, { project: 'app' })).milestones).toHaveLength(1);
  });

  it('given the server unreachable, when a milestone is created, then it is kept here and uploads at the next sync, a warning saying so', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    vi.spyOn(vault.remote, 'listChanges').mockRejectedValue(new RemoteUnavailableError());
    const warnings: string[] = [];

    // Act
    const created = await createMilestone(laptop.services, (code) => warnings.push(code), {
      project: 'app',
      title: 'Beta',
    });

    // Assert
    expect(created.synced).toBe(false);
    expect(formatMilestoneChanged(created)).toBe('Created the milestone Beta in Mosaic app (key app).');
    expect(warnings).toContain('sync-pending');
  });
});

describe('an issue’s milestone in the CLI (UC-65, FR-IS-08)', () => {
  it('given another issue project’s milestone, when an issue is given it, then it is refused; a closed one is refused, but one set stays', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createProject(laptop.services, quiet, { kind: 'issue', name: 'Web', key: 'web' });
    const web = await createMilestone(laptop.services, quiet, { project: 'web', title: 'Launch' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Old' });
    await closeMilestone(laptop.services, quiet, { project: 'app', milestone: 'Old' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });
    await closeMilestone(laptop.services, quiet, { project: 'app', milestone: 'Beta' });

    // Act
    const other = await codeOf(
      editIssue(laptop.services, quiet, { issue: 'app#1', milestone: web.milestone.id, input: false }),
    );
    const byTitle = await codeOf(
      editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Launch', input: false }),
    );
    const closed = await codeOf(editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Old', input: false }));
    const kept = await editIssue(laptop.services, quiet, {
      issue: 'app#1',
      milestone: 'Beta',
      title: 'Fix the login page',
      input: false,
    });

    // Assert
    expect(other).toMatchObject({ code: 'milestone-other-project', exit: 2 });
    expect(byTitle).toMatchObject({ code: 'milestone-not-found', exit: 2 });
    expect(closed).toMatchObject({ code: 'milestone-closed', exit: 2 });
    expect(kept.issue).toMatchObject({ title: 'Fix the login page', milestone: { title: 'Beta', closed: true } });
  });

  it('given an issue with a milestone, when moved to another issue project, then it has none there', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createProject(laptop.services, quiet, { kind: 'issue', name: 'Web', key: 'web' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });

    // Act
    const moved = await editIssue(laptop.services, quiet, { issue: 'app#1', project: 'web', input: false });

    // Assert
    expect(moved.issue).toMatchObject({ reference: 'web#1', milestone: null });
    expect((await listMilestones(laptop.services, quiet, { project: 'app' })).milestones[0]?.progress.total).toBe(0);
  });
});

describe('mosaic milestone delete and the Trash (UC-65 AF-02, FR-IS-11)', () => {
  it('given a milestone on an issue, when deleted, then it is in the Trash, cleared from the issue, and restored it is on none', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });

    // Act
    const deleted = await deleteMilestone(laptop.services, quiet, { project: 'app', milestone: 'beta' });
    const issue = await showIssue(laptop.services, quiet, { issue: 'app#1' });
    const trash = await listTrash(laptop.services, quiet, { timeZone: 'UTC' });
    const restored = await restoreFromTrash(laptop.services, quiet, { entry: deleted.milestone.id });
    const after = await showIssue(laptop.services, quiet, { issue: 'app#1' });

    // Assert
    expect(deleted).toMatchObject({ issues: 1, synced: true, milestone: { title: 'Beta' } });
    expect(formatMilestoneDeleted(deleted)).toBe(
      'Moved the milestone Beta to the Trash, and cleared it from 1 issue, which it does not go back on when restored; uploaded the change.',
    );
    expect(issue.issue.milestone).toBeNull();
    expect(trash.entries).toEqual([
      expect.objectContaining({
        id: deleted.milestone.id,
        kind: 'milestone',
        path: 'Beta',
        milestone: {
          project: { id: expect.any(String) as string, key: 'app', name: 'Mosaic app' },
          withProject: false,
          needsProject: false,
        },
      }),
    ]);
    expect(formatTrash(trash, 'UTC')).toContain('Beta (milestone of Mosaic app, key app), deleted ');
    expect(restored).toMatchObject({
      kind: 'milestone',
      path: 'Beta',
      milestone: { moved: false, projectRestored: false },
      synced: true,
    });
    expect(formatTrashRestored(restored)).toBe(
      'Restored the milestone Beta to Mosaic app (key app), and uploaded the change; it is on none of the issues it was cleared from.',
    );
    expect(after.issue.milestone).toBeNull();
    expect(
      (await listMilestones(laptop.services, quiet, { project: 'app' })).milestones.map((each) => each.title),
    ).toEqual(['Beta']);
  });

  it('given a deleted milestone whose title another took since, when restored, then it comes back numbered', async () => {
    // Arrange
    const { laptop } = await withIssue();
    const first = await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await deleteMilestone(laptop.services, quiet, { project: 'app', milestone: 'Beta' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'beta' });

    // Act
    const restored = await restoreFromTrash(laptop.services, quiet, { entry: first.milestone.id });

    // Assert
    expect(restored).toMatchObject({ from: 'Beta', path: 'Beta 2' });
    expect(formatTrashRestored(restored)).toContain('as Beta 2, another milestone having its title now');
  });

  it('given a deleted milestone whose project is gone for good, when restored, then it needs --project and goes into that issue project', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createProject(laptop.services, quiet, { kind: 'issue', name: 'Web', key: 'web' });
    const beta = await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await deleteMilestone(laptop.services, quiet, { project: 'app', milestone: 'Beta' });
    const project = await deleteProject(laptop.services, quiet, {
      project: 'app',
      issues: 'trash',
      yes: true,
      input: false,
    });
    await deleteFromTrash(laptop.services, quiet, { entry: project.project.id, yes: true, input: false });

    // Act
    const listed = await listTrash(laptop.services, quiet, { timeZone: 'UTC' });
    const refused = await codeOf(restoreFromTrash(laptop.services, quiet, { entry: beta.milestone.id }));
    const restored = await restoreFromTrash(laptop.services, quiet, { entry: beta.milestone.id, project: 'web' });

    // Assert
    expect(listed.entries.find((entry) => entry.id === beta.milestone.id)?.milestone).toMatchObject({
      needsProject: true,
    });
    expect(formatTrash(listed, 'UTC')).toContain(
      'its issue project gone: restore it with --project <issue-project-key>',
    );
    expect(refused).toMatchObject({ code: 'issue-project-needed', exit: 2 });
    expect(restored.milestone).toMatchObject({ project: { key: 'web' }, moved: true });
    expect(formatTrashRestored(restored)).toContain('to Web (key web), as its issue project is gone');
    expect(
      (await listMilestones(laptop.services, quiet, { project: 'web' })).milestones.map((each) => each.title),
    ).toEqual(['Beta']);
  });

  it('given an issue project with milestones, when deleted with its issues moved to another, then its milestones move too', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createProject(laptop.services, quiet, { kind: 'issue', name: 'Web', key: 'web' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await createMilestone(laptop.services, quiet, { project: 'web', title: 'beta' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });

    // Act
    const deleted = await deleteProject(laptop.services, quiet, {
      project: 'app',
      issues: 'web',
      yes: true,
      input: false,
    });
    const listed = await listMilestones(laptop.services, quiet, { project: 'web' });

    // Assert
    expect(deleted.held).toEqual({ workItems: 1, milestones: 1 });
    expect(listed.milestones.map((each) => [each.title, each.progress])).toEqual([
      ['beta', { closed: 0, total: 0 }],
      ['Beta 2', { closed: 0, total: 1 }],
    ]);
  });
});

describe('mosaic milestone on an agent device (UC-65 AF-03, §7)', () => {
  it('given an agent device, when it creates, edits, closes and reopens its project’s milestones, then the full device sees them', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const agent = await cliOf(vault, 'Agent', { agent: true });

    // Act
    await createMilestone(agent.services, quiet, { project: 'app', title: 'Beta' });
    await editMilestone(agent.services, quiet, { project: 'app', milestone: 'Beta', due: '2027-01-15' });
    await closeMilestone(agent.services, quiet, { project: 'app', milestone: 'Beta' });
    await reopenMilestone(agent.services, quiet, { project: 'app', milestone: 'Beta' });
    await editIssue(agent.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });
    const listed = await listMilestones(laptop.services, quiet, { project: 'app' });

    // Assert
    expect(listed.milestones).toEqual([
      expect.objectContaining({
        title: 'Beta',
        dueDate: '2027-01-15',
        closed: false,
        progress: { closed: 0, total: 1 },
      }),
    ]);
  });

  it('given an agent device, when it deletes a milestone, then it is refused naming the rule, exit 8, and the milestone stays', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const agent = await cliOf(vault, 'Agent', { agent: true });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });

    // Act
    const refused = await codeOf(deleteMilestone(agent.services, quiet, { project: 'app', milestone: 'Beta' }));

    // Assert
    expect(refused).toEqual({
      code: 'agent-device-refused',
      message: 'An agent device cannot delete milestones. Use a full device.',
      exit: 8,
    });
    expect((await listMilestones(laptop.services, quiet, { project: 'app' })).milestones).toHaveLength(1);
  });
});

describe('mosaic today’s milestones (UC-65, FR-TD-02)', () => {
  it('given an open milestone overdue with open issues and a closed one, when the dashboard is read, then only the open one is listed with its issues', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta', due: '2020-01-15' });
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Alpha', due: '2020-01-01' });
    await editIssue(laptop.services, quiet, { issue: 'app#1', milestone: 'Beta', input: false });
    await createIssue(laptop.services, quiet, {
      project: 'app',
      title: 'Dark mode',
      milestone: 'Alpha',
      draft: false,
      input: false,
    });
    await closeMilestone(laptop.services, quiet, { project: 'app', milestone: 'Alpha' });

    // Act
    const report = await today(laptop.services, quiet);

    // Assert
    expect(report.milestones).toEqual([
      {
        id: expect.any(String) as string,
        title: 'Beta',
        project: expect.objectContaining({ key: 'app' }) as unknown,
        dueDate: '2020-01-15',
        overdue: true,
        progress: { closed: 0, total: 1 },
        issues: [{ id: expect.any(String) as string, title: 'Fix the login', reference: 'app#1' }],
      },
    ]);
  });
});
