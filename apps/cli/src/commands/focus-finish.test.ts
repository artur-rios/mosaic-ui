import {
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  RemoteUnavailableError,
  SessionEndedError,
  VaultKeyStore,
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import { createFakeServices } from '../testing';
import { focus, focusBreak, focusStart, focusStop, formatFocus, formatFocusStarted } from './focus';
import { makeInbox } from './project';
import { createTask, formatTaskShown, showTask } from './task';
import { today } from './today';

// UC-47 in the CLI (FR-CL-02): a session whose end has passed is marked completed by the CLI when it syncs, as the next
// device opened does (AF-01), and uploaded; the CLI never notifies. `mosaic focus` says so, with the work item's count
// against its estimate (step 3, AF-03) and what comes next: a short break, a long one after the settings' number of
// focus sessions on the same day (the owner's decision of 2026-12-10), or the next focus session after a break (AF-02).
// `mosaic focus break` starts the break offered, or the one --short or --long names (step 4), asking first when a
// session is on, as a start does (FR-PO-05). `mosaic task show` gives the count beside the estimate (FR-PO-11). An agent
// device is refused, exit 8 (§7).

const closers: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T09:00:00.000Z') });
});

afterEach(() => {
  vi.useRealTimers();
  for (const close of closers.splice(0)) {
    close();
  }
});

const MINUTE = 60_000;

/** A time of day as the CLI says it, on this computer's clock. */
function hm(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    new Date(iso),
  );
}

/** The clock moves on `minutes`, as if the computer waited. */
function wait(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * MINUTE);
}

function listed(id: string, name: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name,
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-08T10:00:00Z'),
    lastActiveAt: new Date('2026-12-08T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

async function deviceOf(
  vault: UnlockedVault,
  { agent = false, name = 'Laptop' }: { agent?: boolean; name?: string } = {},
) {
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
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });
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

/** A computer of the vault with a task estimated at two sessions in its Inbox. */
async function withTask() {
  const vault = await unlockedVault();
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  const { task } = await createTask(cli.services, quiet, { title: 'Write the report', estimate: '2', input: false });
  return { vault, cli, task };
}

describe('mosaic focus once a session has ended (UC-47 steps 2 to 4, AF-01)', () => {
  it('given a focus session for a task whose end has passed, when `mosaic focus` runs, then it marks it completed, uploads it, and says the count and the short break that comes next', async () => {
    // Arrange
    const { cli, task } = await withTask();
    const { session } = await focusStart(cli.services, quiet, { task: task.id, input: false });
    wait(26);

    // Act
    const shown = await focus(cli.services, quiet);
    const again = await focus(cli.services, quiet);

    // Assert
    expect(shown.session).toBeNull();
    expect(shown.completed).toMatchObject([{ id: session.id, state: 'completed', remainingSeconds: 0 }]);
    expect(shown.offer).toEqual({
      next: 'short-break',
      minutes: 5,
      focusSessions: 1,
      after: expect.objectContaining({ id: session.id, kind: 'focus', state: 'completed' }) as unknown,
      count: { done: 1, estimate: 2 },
    });
    expect(again.completed).toEqual([]);
    expect(again.offer?.after.id).toBe(session.id);
    expect(formatFocus(shown)).toBe(
      [
        `Focus on “Write the report”: completed at ${hm(session.endsAt)}.`,
        '“Write the report”: 1 of 2 sessions.',
        'Next: a 5-minute short break. Start it with `mosaic focus break`.',
      ].join('\n'),
    );
  });

  it('given a session completed by another computer, when this one syncs, then it shows it completed, completes nothing itself, and offers the same', async () => {
    // Arrange
    const { vault, cli, task } = await withTask();
    const desktop = await deviceOf(vault, { name: 'Desktop' });
    const { session } = await focusStart(cli.services, quiet, { task: task.id, input: false });
    wait(30);
    await focus(cli.services, quiet);

    // Act
    const shown = await focus(desktop.services, quiet);

    // Assert
    expect(shown.completed).toEqual([]);
    expect(shown.offer).toMatchObject({ next: 'short-break', after: { id: session.id, startedHere: false } });
  });

  it('given a session whose end passed while no device ran, when another computer runs `mosaic today` hours later, then it marks it completed (AF-01)', async () => {
    // Arrange
    const { vault, cli } = await withTask();
    const desktop = await deviceOf(vault, { name: 'Desktop' });
    const { session } = await focusStart(cli.services, quiet, { input: false });
    wait(5 * 60);

    // Act
    const report = await today(desktop.services, quiet);
    const onLaptop = await focus(cli.services, quiet);

    // Assert
    expect(report.focus).toBeNull();
    expect(onLaptop.completed).toEqual([]);
    expect(onLaptop.offer).toMatchObject({ after: { id: session.id, state: 'completed' } });
  });

  it('given a session ended while the server cannot be reached, when `mosaic focus` runs, then it is completed here and uploads at the next sync', async () => {
    // Arrange
    const { vault, cli } = await withTask();
    const desktop = await deviceOf(vault, { name: 'Desktop' });
    const { session } = await focusStart(cli.services, quiet, { input: false });
    wait(26);
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const offline = await focus(cli.services, quiet);
    await focus(cli.services, quiet);
    const elsewhere = await focus(desktop.services, quiet);

    // Assert
    expect(offline.completed.map(({ id }) => id)).toEqual([session.id]);
    expect(elsewhere.completed).toEqual([]);
    expect(elsewhere.offer?.after.id).toBe(session.id);
  });

  it('given a task past its estimate, when its third session is completed, then the count shows above the estimate (AF-03)', async () => {
    // Arrange
    const { cli, task } = await withTask();
    for (let each = 0; each < 3; each += 1) {
      await focusStart(cli.services, quiet, { task: task.id, input: false });
      wait(26);
    }

    // Act
    const shown = await focus(cli.services, quiet);

    // Assert
    expect(shown.offer?.count).toEqual({ done: 3, estimate: 2 });
    expect(formatFocus(shown)).toContain('“Write the report”: 3 of 2 sessions.');
  });

  it('given the fourth focus session of the day completed, when `mosaic focus` runs, then a long break is offered', async () => {
    // Arrange
    const { cli } = await withTask();
    for (let each = 0; each < 4; each += 1) {
      await focusStart(cli.services, quiet, { input: false });
      wait(26);
    }

    // Act
    const shown = await focus(cli.services, quiet);

    // Assert
    expect(shown.offer).toMatchObject({ next: 'long-break', minutes: 15, focusSessions: 4, count: null });
    expect(formatFocus(shown)).toBe(
      [
        `Focus: completed at ${hm(shown.offer?.after.endsAt ?? '')}.`,
        'Next: a 15-minute long break, after 4 focus sessions today. Start it with `mosaic focus break`.',
      ].join('\n'),
    );
  });

  it('given a session stopped, when `mosaic focus` runs, then nothing is completed or offered: a stopped session never counts', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await focusStart(cli.services, quiet, { input: false });
    wait(1);
    await focusStop(cli.services, quiet);
    wait(30);

    // Act
    const shown = await focus(cli.services, quiet);

    // Assert
    expect(shown).toEqual({ session: null, completed: [], offer: null });
    expect(formatFocus(shown)).toBe('No focus session is on: start one with `mosaic focus start`.');
  });
});

describe('mosaic focus break (UC-47 step 4, AF-02, FR-PO-05, FR-PO-08)', () => {
  it('given a short break offered, when run, then a 5-minute short break starts and uploads; once over, the next focus session is offered', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await focusStart(cli.services, quiet, { input: false });
    wait(26);

    // Act
    const started = await focusBreak(cli.services, quiet, { input: false });
    wait(6);
    const after = await focus(cli.services, quiet);

    // Assert
    expect(started).toMatchObject({ session: { kind: 'short-break', workItem: null, state: 'running' }, synced: true });
    expect(Date.parse(started.session.endsAt) - Date.parse(started.session.startedAt)).toBe(5 * MINUTE);
    expect(formatFocusStarted(started)).toBe(
      `Started a 5-minute short break, ending at ${hm(started.session.endsAt)}, and uploaded it.`,
    );
    expect(after.offer).toMatchObject({ next: 'focus', minutes: 25, after: { id: started.session.id } });
    expect(formatFocus(after)).toBe(
      [
        `Short break: completed at ${hm(started.session.endsAt)}.`,
        'Next: a 25-minute focus session. Start it with `mosaic focus start`.',
      ].join('\n'),
    );
  });

  it('given a long break offered, when run without a flag, then the long break starts', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    for (let each = 0; each < 4; each += 1) {
      await focusStart(cli.services, quiet, { input: false });
      wait(26);
    }

    // Act
    const started = await focusBreak(cli.services, quiet, { input: false });

    // Assert
    expect(started.session.kind).toBe('long-break');
    expect(Date.parse(started.session.endsAt) - Date.parse(started.session.startedAt)).toBe(15 * MINUTE);
  });

  it.each([
    ['--long', 'long-break', 'long-break'],
    ['--short', 'short-break', 'short-break'],
  ] as const)('given a short break offered, when run with %s, then that break starts', async (_, kind, expected) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await focusStart(cli.services, quiet, { input: false });
    wait(26);

    // Act
    const started = await focusBreak(cli.services, quiet, { kind, input: false });

    // Assert
    expect(started.session.kind).toBe(expected);
  });

  it('given nothing offered, when run, then a short break starts', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const started = await focusBreak(cli.services, quiet, { input: false });

    // Assert
    expect(started.session.kind).toBe('short-break');
  });

  it('given a session on and no terminal, when run without --yes, then it fails naming --yes, exit 2; with --yes the session is stopped and the break starts', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const { session } = await focusStart(cli.services, quiet, { input: false });

    // Act
    const refused = await focusBreak(cli.services, quiet, { input: false }).catch((error: unknown) => error);
    const started = await focusBreak(cli.services, quiet, { yes: true, input: false });

    // Assert
    expect(refused).toBeInstanceOf(UsageError);
    expect((refused as Error).message).toBe('A focus session is on. Pass --yes to stop it and start the break.');
    expect(started.stopped).toMatchObject([{ id: session.id, state: 'stopped' }]);
    expect(started.session.kind).toBe('short-break');
    expect(formatFocusStarted(started)).toMatch(/^Stopped the session that was on\.\nStarted a 5-minute short break/u);
  });

  it('given an agent device, when run, then it is refused, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const refused = await focusBreak(agent.services, quiet, { input: false }).catch((error: unknown) => error);

    // Assert
    expect(refused).toMatchObject({ code: 'agent-device-refused' });
    expect(exitCodeFor((refused as { code: string }).code)).toBe(8);
  });
});

describe('mosaic task show with focus sessions done (UC-47 step 3, AF-03, FR-PO-11)', () => {
  it('given a task estimated at two sessions with one completed, when shown, then the count shows beside the estimate', async () => {
    // Arrange
    const { cli, task } = await withTask();
    await focusStart(cli.services, quiet, { task: task.id, input: false });
    wait(26);

    // Act
    const shown = await showTask(cli.services, quiet, { task: task.id });

    // Assert
    expect(shown.focusSessions).toBe(1);
    expect(formatTaskShown(shown)).toMatch(/\nEstimate 1 of 2 sessions(\n|$)/u);
  });

  it('given a task with none completed, when shown, then it says 0 of its estimate', async () => {
    // Arrange
    const { cli, task } = await withTask();

    // Act
    const shown = await showTask(cli.services, quiet, { task: task.id });

    // Assert
    expect(shown.focusSessions).toBe(0);
    expect(formatTaskShown(shown)).toMatch(/\nEstimate 0 of 2 sessions(\n|$)/u);
  });

  it('given the count unknown (an agent device holds no Pomodoro), when shown, then the estimate shows alone', () => {
    // Arrange
    const shown = {
      task: {
        id: 't',
        project: { id: 'p', key: 'INBOX', name: 'Inbox' },
        column: { id: 'c', name: 'To do' },
        position: 0,
        title: 'Write the report',
        description: null,
        startDate: null,
        dueDate: null,
        dueTime: null,
        tags: [],
        estimate: 2,
        done: false,
        links: [],
        subtasks: [],
        recurrence: null,
        plannedFor: null,
        kind: 'Task' as const,
        number: null,
        reference: null,
        closeReason: null,
        milestone: null,
      },
      focusSessions: null,
    };

    // Act
    const text = formatTaskShown(shown);

    // Assert
    expect(text).toContain('\nEstimate 2 sessions');
  });
});
