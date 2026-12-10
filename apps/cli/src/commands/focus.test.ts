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
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import {
  focus,
  focusPause,
  focusResume,
  focusStart,
  focusStop,
  formatFocus,
  formatFocusChanged,
  formatFocusStarted,
  FocusStartCancelledError,
} from './focus';
import { makeInbox } from './project';
import { createTask } from './task';
import { formatToday, today } from './today';

// UC-45 in the CLI (FR-CL-02): `mosaic focus start` starts a focus session, alone or for a task, and `mosaic focus` shows
// the session on, its time left computed from its end time (FR-PO-03); `mosaic today` shows it too. A session on asks to
// be stopped first (AF-01): at a terminal, or with --yes (FR-CL-10). The CLI never notifies its end. A session this
// computer started, stopped by a later start on another device, is said once, naming that device (the owner's decision of
// 2026-12-10). An agent device is refused, exit 8: Pomodoro is a full device's (§7).

const closers: (() => void)[] = [];

afterEach(() => {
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
    signedInAt: new Date('2026-12-08T10:00:00Z'),
    lastActiveAt: new Date('2026-12-08T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

async function deviceOf(
  vault: UnlockedVault,
  { agent = false, terminal, name = 'Laptop' }: { agent?: boolean; terminal?: Terminal; name?: string } = {},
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
    ...(terminal === undefined ? {} : { terminal }),
  });
  return { id, services };
}

const quiet = () => undefined;

/** A terminal where a person answers `answer` to every question. */
function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

const later = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('mosaic focus start (UC-45 main flow, FR-PO-01, FR-PO-02)', () => {
  it('given no session, when run alone, then a 25-minute focus session runs and is uploaded, and `mosaic focus` shows it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const before = Date.now();

    // Act
    const started = await focusStart(cli.services, quiet, { input: false });
    const shown = await focus(cli.services, quiet);

    // Assert
    expect(started).toMatchObject({
      session: { kind: 'focus', workItem: null, state: 'running', pausedAt: null, startedHere: true },
      stopped: [],
      synced: true,
    });
    const { session } = started;
    expect(Date.parse(session.endsAt) - Date.parse(session.startedAt)).toBe(25 * 60_000);
    expect(Date.parse(session.startedAt)).toBeGreaterThanOrEqual(before);
    expect(session.remainingSeconds).toBeGreaterThan(24 * 60);
    expect(session.remainingSeconds).toBeLessThanOrEqual(25 * 60);
    expect(Object.keys(session).sort()).toEqual([
      'endsAt',
      'id',
      'kind',
      'pausedAt',
      'remainingSeconds',
      'startedAt',
      'startedHere',
      'state',
      'workItem',
    ]);
    expect(shown.session?.id).toBe(session.id);
    expect(formatFocusStarted(started)).toMatch(
      /^Started a 25-minute focus session, ending at .+, and uploaded it\.$/u,
    );
    expect(formatFocus(shown)).toMatch(/^Focus: \d+:\d{2} left, until .+\.$/u);
  });

  it('given a task, when run for it by the start of its id, then the session is for that task', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await makeInbox(cli.services, quiet);
    const { task } = await createTask(cli.services, quiet, { title: 'Write the report', input: false });

    // Act
    const started = await focusStart(cli.services, quiet, { task: task.id.slice(0, 8), input: false });

    // Assert
    expect(started.session.workItem).toEqual({ id: task.id, title: 'Write the report' });
    expect(formatFocusStarted(started)).toContain('for “Write the report”');
    expect(formatFocus({ session: started.session, completed: [], offer: null })).toContain('“Write the report”');
  });

  it('given no session, when `mosaic focus` is run, then it says none is on', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const shown = await focus(cli.services, quiet);

    // Assert
    expect(shown).toEqual({ session: null, completed: [], offer: null });
    expect(formatFocus(shown)).toBe('No focus session is on: start one with `mosaic focus start`.');
  });

  it('given the server cannot be reached, when run, then the session starts here and uploads at the next sync (AF-02)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());
    const warnings: string[] = [];

    // Act
    const started = await focusStart(cli.services, (code) => warnings.push(code), { input: false });

    // Assert
    expect(started.synced).toBe(false);
    expect(warnings).toContain('sync-pending');
    expect(formatFocusStarted(started)).toContain('uploads at the next sync');
    expect((await focus(cli.services, quiet)).session?.id).toBe(started.session.id);
  });

  it('given an agent device, when either command is run, then it is refused, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const results = await Promise.all(
      [() => focus(agent.services, quiet), () => focusStart(agent.services, quiet, { yes: true, input: false })].map(
        (run) => run().catch((caught: unknown) => caught),
      ),
    );

    // Assert
    for (const error of results) {
      expect(error).toMatchObject({
        code: 'agent-device-refused',
        message: 'An agent device cannot use Pomodoro. Use a full device.',
      });
      expect(exitCodeFor((error as { code: string }).code)).toBe(8);
    }
  });
});

describe('mosaic focus start with a session on (UC-45 AF-01, FR-CL-10)', () => {
  it('given a session on and no terminal, when run without --yes, then it fails naming --yes, exit 2, and nothing changes', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const { session } = await focusStart(cli.services, quiet, { input: false });

    // Act
    const refused = await focusStart(cli.services, quiet, { input: false }).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(UsageError);
    expect((refused as Error).message).toContain('--yes');
    expect(exitCodeFor((refused as UsageError).code)).toBe(2);
    expect((await focus(cli.services, quiet)).session?.id).toBe(session.id);
  });

  it('given a session on, when run with --yes, then it is stopped and the new one runs', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const first = await focusStart(cli.services, quiet, { input: false });

    // Act
    const second = await focusStart(cli.services, quiet, { yes: true, input: false });

    // Assert
    expect(second.stopped).toMatchObject([{ id: first.session.id, state: 'stopped' }]);
    expect((await focus(cli.services, quiet)).session?.id).toBe(second.session.id);
    expect(formatFocusStarted(second)).toContain('Stopped the session that was on.');
  });

  it.each([
    ['no', false],
    ['yes', true],
  ])(
    'given a session on and a person at a terminal answering %s, when run, then it is stopped only on yes',
    async (answer, stops) => {
      // Arrange
      const vault = await unlockedVault();
      const { terminal, ask } = terminalAnswering(answer);
      const cli = await deviceOf(vault, { terminal });
      const first = await focusStart(cli.services, quiet, { input: true });

      // Act
      const result = await focusStart(cli.services, quiet, { input: true }).catch((error: unknown) => error);

      // Assert
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]?.[0]).toMatch(
        /^A focus session is on: \d+:\d{2} left\. Stop it and start this one\? \[y\/N\] $/u,
      );
      const current = (await focus(cli.services, quiet)).session?.id;
      if (stops) {
        expect(current).not.toBe(first.session.id);
      } else {
        expect(result).toBeInstanceOf(FocusStartCancelledError);
        expect(current).toBe(first.session.id);
      }
    },
  );
});

describe('two computers starting a session offline (the owner’s decision of 2026-12-10)', () => {
  it('given a session started here, then a later one offline on the desktop, when both sync, then the later one is on and this computer says once why its own stopped', async () => {
    // Arrange
    const vault = await unlockedVault();
    const laptop = await deviceOf(vault, { name: 'Laptop' });
    const desktop = await deviceOf(vault, { name: 'Desktop' });
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());
    const mine = await focusStart(laptop.services, quiet, { input: false });
    await later();
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());
    const theirs = await focusStart(desktop.services, quiet, { input: false });
    await focus(desktop.services, quiet);
    const warnings: { code: string; message: string }[] = [];

    // Act
    const shown = await focus(laptop.services, (code, message) => warnings.push({ code, message }));
    const again = await focus(laptop.services, (code, message) => warnings.push({ code, message }));

    // Assert
    expect(shown.session?.id).toBe(theirs.session.id);
    expect(shown.session?.startedHere).toBe(false);
    expect(again.session?.id).toBe(theirs.session.id);
    const said = warnings.filter(({ code }) => code === 'focus-session-stopped');
    expect(said).toHaveLength(1);
    expect(said[0]?.message).toBe(
      `The focus session started here at ${mine.session.startedAt} was stopped: a session started later on Desktop.`,
    );
    expect((await focus(desktop.services, quiet)).session?.id).toBe(theirs.session.id);
  });
});

describe('mosaic today with a session on (UC-38 with UC-45)', () => {
  it('given a session on, when run, then it shows it; without one, focus is null', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await makeInbox(cli.services, quiet);
    const empty = await today(cli.services, quiet);
    const { session } = await focusStart(cli.services, quiet, { input: false });

    // Act
    const report = await today(cli.services, quiet);

    // Assert
    expect(empty.focus).toBeNull();
    expect(report.focus?.id).toBe(session.id);
    expect(formatToday(report)).toMatch(/\nFocus: \d+:\d{2} left, until .+\.\n/u);
  });

  it('given an agent device, when run, then focus is null: Pomodoro is a full device’s', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const report = await today(agent.services, quiet);

    // Assert
    expect(report.focus).toBeNull();
  });
});

// UC-46 in the CLI (FR-CL-02): `mosaic focus pause`, `resume` and `stop` change the session on, after one sync, then
// upload the change; unreachable, the change is made here and uploads at the next sync (AF-02). With no session on, or
// one already paused or running, each is refused, exit 2. An agent device is refused, exit 8 (§7).

describe('mosaic focus pause, resume and stop (UC-46 main flow)', () => {
  it('given a session running, when paused then resumed then stopped, then each changes it, uploads it and says so', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const other = await deviceOf(vault, { name: 'Desktop' });
    const { session } = await focusStart(cli.services, quiet, { input: false });

    // Act
    const paused = await focusPause(cli.services, quiet);
    const pausedThere = await focus(other.services, quiet);
    await later();
    const resumed = await focusResume(cli.services, quiet);
    const resumedThere = await focus(other.services, quiet);
    const stopped = await focusStop(cli.services, quiet);
    const stoppedThere = await focus(other.services, quiet);

    // Assert
    expect(paused).toMatchObject({ session: { id: session.id, state: 'paused' }, synced: true });
    expect(paused.session.pausedAt).not.toBeNull();
    expect(Object.keys(paused).sort()).toEqual(['session', 'synced']);
    expect(pausedThere.session).toMatchObject({ id: session.id, state: 'paused', pausedAt: paused.session.pausedAt });
    expect(formatFocusChanged('pause', paused)).toMatch(
      /^Paused the focus session: \d+:\d{2} left, and uploaded it\.$/u,
    );
    expect(formatFocus(pausedThere)).toMatch(/^Focus: paused, \d+:\d{2} left\.$/u);
    expect(resumed).toMatchObject({ session: { id: session.id, state: 'running', pausedAt: null }, synced: true });
    expect(Date.parse(resumed.session.endsAt)).toBeGreaterThan(Date.parse(session.endsAt));
    expect(resumedThere.session).toMatchObject({ state: 'running', endsAt: resumed.session.endsAt });
    expect(formatFocusChanged('resume', resumed)).toMatch(
      /^Resumed the focus session: \d+:\d{2} left, until .+, and uploaded it\.$/u,
    );
    expect(stopped).toMatchObject({ session: { id: session.id, state: 'stopped', remainingSeconds: 0 }, synced: true });
    expect(formatFocusChanged('stop', stopped)).toBe('Stopped the focus session, and uploaded it.');
    expect(stoppedThere.session).toBeNull();
  });

  it('given the server cannot be reached, when paused, then it is paused here and uploads at the next sync (AF-02)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await focusStart(cli.services, quiet, { input: false });
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());
    const warnings: string[] = [];

    // Act
    const paused = await focusPause(cli.services, (code) => warnings.push(code));

    // Assert
    expect(paused.synced).toBe(false);
    expect(warnings).toContain('sync-pending');
    expect(formatFocusChanged('pause', paused)).toContain(': it uploads at the next sync.');
    expect((await focus(cli.services, quiet)).session?.state).toBe('paused');
  });

  it.each([
    ['pause with none on', [], 'pause', 'pomodoro-session-not-on', 'No focus session is on.'],
    ['resume with none on', [], 'resume', 'pomodoro-session-not-on', 'No focus session is on.'],
    ['stop with none on', [], 'stop', 'pomodoro-session-not-on', 'No focus session is on.'],
    ['pause a paused one', ['start', 'pause'], 'pause', 'pomodoro-session-already-paused', 'paused already'],
    ['resume a running one', ['start'], 'resume', 'pomodoro-session-not-paused', 'not paused'],
  ] as const)('given %s, when run, then it is refused, exit 2', async (_, before, action, code, message) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    for (const step of before) {
      if (step === 'start') {
        await focusStart(cli.services, quiet, { input: false });
      } else {
        await focusPause(cli.services, quiet);
      }
    }
    const run = { pause: focusPause, resume: focusResume, stop: focusStop }[action];

    // Act
    const refused = await run(cli.services, quiet).catch((error: unknown) => error);

    // Assert
    expect(refused).toMatchObject({ code });
    expect((refused as Error).message).toContain(message);
    expect(exitCodeFor(code)).toBe(2);
  });

  it('given an agent device, when pause, resume or stop is run, then it is refused, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const results = await Promise.all(
      [focusPause, focusResume, focusStop].map((run) => run(agent.services, quiet).catch((caught: unknown) => caught)),
    );

    // Assert
    for (const error of results) {
      expect(error).toMatchObject({ code: 'agent-device-refused' });
      expect(exitCodeFor((error as { code: string }).code)).toBe(8);
    }
  });
});
