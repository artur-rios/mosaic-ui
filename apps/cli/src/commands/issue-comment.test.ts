import {
  AGENT_CHANGES_OWN_COMMENTS,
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
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { createIssue } from './issue';
import {
  addComment,
  deleteComment,
  editComment,
  formatCommentAdded,
  formatCommentDeleted,
  formatCommentEdited,
  formatComments,
  listComments,
} from './issue-comment';
import { openSync } from './sync';

// UC-64 in the CLI (FR-CL-02, FR-CL-03, FR-CL-10): `mosaic issue comment <issue> <body>` writes a comment, its text
// given as an argument, with --body-file or --stdin; `mosaic issue comments <issue>` lists the thread with each
// comment's device, agent devices marked, and time; `mosaic issue comment edit` and `delete` change one, a deletion
// asked at a terminal or given --yes. An agent device comments on its projects' issues and changes only its own
// comments: another device's is refused naming the rule, exit 8 (AF-02).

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

function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

describe('mosaic issue comment and comments (UC-64 steps 1 to 3, FR-IS-12, FR-IS-13)', () => {
  it('given comments written on two devices, when the thread is listed, then they are in the order written, each with its device and time', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const phone = await cliOf(vault, 'Phone');

    // Act
    const first = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'I can take this.' });
    const second = await addComment(phone.services, quiet, { issue: 'app#1', body: 'Thanks, **ship it**.' });
    const thread = await listComments(laptop.services, quiet, { issue: 'app#1' });

    // Assert
    expect(first).toMatchObject({
      issue: { reference: 'app#1' },
      comment: { body: 'I can take this.', device: { name: 'Laptop', agent: false, current: true } },
      synced: true,
    });
    expect(formatCommentAdded(first)).toBe(
      `Commented on issue app#1 (comment ${first.comment.id.slice(0, 8)}), and uploaded it.`,
    );
    expect(thread.comments.map((comment) => [comment.device.name, comment.device.current, comment.body])).toEqual([
      ['Laptop', true, 'I can take this.'],
      ['Phone', false, 'Thanks, **ship it**.'],
    ]);
    expect(thread.comments[1]?.createdAt).toBe(second.comment.createdAt);
    expect(formatComments(thread)).toBe(
      [
        'Issue app#1, Fix the login: 2 comments.',
        '',
        `${first.comment.id.slice(0, 8)}  Laptop, ${first.comment.createdAt.replace(/\.\d+Z$/u, 'Z')}`,
        '    I can take this.',
        '',
        `${second.comment.id.slice(0, 8)}  Phone, ${second.comment.createdAt.replace(/\.\d+Z$/u, 'Z')}`,
        '    Thanks, **ship it**.',
      ].join('\n'),
    );
  });

  it('given a comment from a file or from standard input, when written, then its text is the file’s or the input’s', async () => {
    // Arrange
    const { laptop } = await withIssue();
    const readFile = vi.fn<(path: string) => Promise<Uint8Array>>(() =>
      Promise.resolve(new TextEncoder().encode('# Review\n\nLooks good.\n')),
    );
    const readStdin = vi.fn(() => Promise.resolve(new TextEncoder().encode('Fixed in **1.2**.\n')));
    const services = { ...laptop.services, noteInput: { ...laptop.services.noteInput, readFile, readStdin } };

    // Act
    const fromFile = await addComment(services, quiet, { issue: 'app#1', bodyFile: 'review.md' });
    const fromStdin = await addComment(services, quiet, { issue: 'app#1', stdin: true });

    // Assert
    expect(readFile).toHaveBeenCalledWith('review.md');
    expect(fromFile.comment.body).toBe('# Review\n\nLooks good.\n');
    expect(fromStdin.comment.body).toBe('Fixed in **1.2**.\n');
  });

  it('given an issue with no comments, when its thread is listed, then it says so', async () => {
    const { laptop } = await withIssue();

    const thread = await listComments(laptop.services, quiet, { issue: 'app#1' });

    expect(thread.comments).toEqual([]);
    expect(formatComments(thread)).toBe('Issue app#1, Fix the login: no comments.');
  });

  it('given the server unreachable, when a comment is written, then it is kept here and uploads at the next sync, a warning saying so', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    vi.spyOn(vault.remote, 'listChanges').mockRejectedValue(new RemoteUnavailableError());
    const warnings: string[] = [];

    // Act
    const written = await addComment(laptop.services, (code) => warnings.push(code), {
      issue: 'app#1',
      body: 'Offline',
    });

    // Assert
    expect(written.synced).toBe(false);
    expect(formatCommentAdded(written)).toBe(`Commented on issue app#1 (comment ${written.comment.id.slice(0, 8)}).`);
    expect(warnings).toContain('sync-pending');
  });
});

describe('mosaic issue comment edit and delete (UC-64 step 4, FR-IS-14, FR-CL-10)', () => {
  it('given a comment, when it is edited on another device, then the thread says so with the new text', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const phone = await cliOf(vault, 'Phone');
    const written = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'Frist' });

    // Act
    const edited = await editComment(phone.services, quiet, { comment: written.comment.id.slice(0, 6), body: 'First' });
    const thread = await listComments(laptop.services, quiet, { issue: 'app#1' });

    // Assert
    expect(edited).toMatchObject({ changed: true, synced: true, comment: { body: 'First' } });
    expect(formatCommentEdited(edited)).toBe(`Edited comment ${written.comment.id.slice(0, 8)}, and uploaded it.`);
    expect(thread.comments[0]?.editedAt).not.toBeNull();
    expect(formatComments(thread)).toContain(', edited ');
  });

  it('given a deletion at a terminal, when answered no and then yes, then the first changes nothing and the second deletes it on every device', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const phone = await cliOf(vault, 'Phone');
    const written = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'Wrong thread' });
    const no = terminalAnswering('n');
    const yes = terminalAnswering('yes');

    // Act
    const cancelled = await codeOf(
      deleteComment({ ...phone.services, terminal: no.terminal }, quiet, { comment: written.comment.id, input: true }),
    );
    const kept = await listComments(laptop.services, quiet, { issue: 'app#1' });
    const deleted = await deleteComment({ ...phone.services, terminal: yes.terminal }, quiet, {
      comment: written.comment.id,
      input: true,
    });
    const after = await listComments(laptop.services, quiet, { issue: 'app#1' });

    // Assert
    expect(cancelled.code).toBe('comment-deletion-cancelled');
    expect(kept.comments).toHaveLength(1);
    expect(no.ask).toHaveBeenCalledWith(expect.stringContaining('cannot be restored'));
    expect(deleted).toMatchObject({ comment: { body: 'Wrong thread' }, synced: true });
    expect(formatCommentDeleted(deleted)).toBe(
      `Deleted comment ${written.comment.id.slice(0, 8)}: its text stays in the issue’s history, and the deletion is uploaded.`,
    );
    expect(after.comments).toEqual([]);
  });

  it('given a deletion without a terminal or with --no-input, when run without --yes, then it fails naming --yes and nothing is asked', async () => {
    // Arrange
    const { laptop } = await withIssue();
    const written = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'Kept' });
    const asked = terminalAnswering('yes');

    // Act
    const noTerminal = await codeOf(
      deleteComment(laptop.services, quiet, { comment: written.comment.id, input: true }),
    );
    const noInput = await codeOf(
      deleteComment({ ...laptop.services, terminal: asked.terminal }, quiet, {
        comment: written.comment.id,
        input: false,
      }),
    );

    // Assert
    for (const refused of [noTerminal, noInput]) {
      expect(refused).toMatchObject({ code: 'usage', exit: 2 });
      expect(refused.message).toContain('--yes');
    }
    expect(asked.ask).not.toHaveBeenCalled();
    expect((await listComments(laptop.services, quiet, { issue: 'app#1' })).comments).toHaveLength(1);
  });
});

describe('mosaic issue comment on an agent device (UC-64 actors, AF-02, FR-CL-12)', () => {
  it('given an agent device, when it comments, edits and deletes its own comments, then the full device lists what is left marked as an agent’s', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const agent = await cliOf(vault, 'Agent', { agent: true });

    // Act
    const kept = await addComment(agent.services, quiet, { issue: 'app#1', body: 'Triaged.' });
    const gone = await addComment(agent.services, quiet, { issue: 'app#1', body: 'Oops.' });
    await editComment(agent.services, quiet, { comment: kept.comment.id, body: 'Triaged: a duplicate.' });
    await deleteComment(agent.services, quiet, { comment: gone.comment.id, yes: true, input: false });
    const thread = await listComments(laptop.services, quiet, { issue: 'app#1' });

    // Assert
    expect(thread.comments).toHaveLength(1);
    expect(thread.comments[0]).toMatchObject({
      body: 'Triaged: a duplicate.',
      device: { name: 'Agent', agent: true, current: false },
      mayChange: true,
    });
    expect(formatComments(thread)).toContain('  Agent (agent device), ');
  });

  it("given a full device's comment, when an agent device edits or deletes it, then it is refused naming the rule, exit 8, before anything is asked", async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const agent = await cliOf(vault, 'Agent', { agent: true });
    const written = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'Mine' });
    const asked = terminalAnswering('yes');

    // Act
    const edit = await codeOf(editComment(agent.services, quiet, { comment: written.comment.id, body: 'Taken over' }));
    const remove = await codeOf(
      deleteComment({ ...agent.services, terminal: asked.terminal }, quiet, {
        comment: written.comment.id,
        input: true,
      }),
    );
    const listedOnAgent = await listComments(agent.services, quiet, { issue: 'app#1' });

    // Assert
    for (const refused of [edit, remove]) {
      expect(refused).toEqual({ code: 'agent-device-refused', message: AGENT_CHANGES_OWN_COMMENTS, exit: 8 });
    }
    expect(asked.ask).not.toHaveBeenCalled();
    expect(listedOnAgent.comments).toMatchObject([{ body: 'Mine', mayChange: false, device: { name: 'Laptop' } }]);
  });
});
