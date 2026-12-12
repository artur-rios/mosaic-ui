import {
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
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

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import { focus, focusPause, focusResume, focusSettings, focusStart, formatFocusSettings } from './focus';
import { makeInbox } from './project';

// UC-49 in the CLI (FR-CL-02): `mosaic focus settings` shows the vault's Pomodoro settings, 25, 5 and 15 minutes and 4
// sessions until changed (step 1), and with --focus, --short-break, --long-break or --sessions changes those, the others
// kept, saved and synced, so another computer's next session takes them (step 2). A value that is no whole number from 1
// to its most is refused, exit 2, before anything is read (AF-01); a session on keeps its end (AF-02). --json answers its
// documented shape (FR-CL-03); an agent device is refused, exit 8 (§7).

const closers: (() => void)[] = [];

// Thursday, 10 December 2026, from midnight to midday on every computer’s clock from UTC−9 to UTC+12.
const NOW = new Date('2026-12-10T09:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  for (const close of closers.splice(0)) {
    close();
  }
});

const MINUTE = 60_000;

/** The clock moves on `minutes`, as if the computer waited. */
function wait(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * MINUTE);
}

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: 'Laptop',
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

async function deviceOf(vault: UnlockedVault, { agent = false }: { agent?: boolean } = {}) {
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
  vault.remote.addDevice(listed(id, keys.signingPublicKey, agent));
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

const DEFAULTS = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, sessionsBeforeLongBreak: 4 };

async function withVault() {
  const vault = await unlockedVault();
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  return { vault, cli };
}

describe('mosaic focus settings (UC-49 main flow, FR-PO-09)', () => {
  it('given settings never changed, when run without options, then it shows 25, 5 and 15 minutes and 4 sessions, changing nothing', async () => {
    // Arrange
    const { cli } = await withVault();

    // Act
    const report = await focusSettings(cli.services, quiet, {});

    // Assert
    expect(report).toEqual({ settings: DEFAULTS, changed: [], synced: null });
    expect(formatFocusSettings(report)).toBe(
      ['Focus: 25 minutes.', 'Short break: 5 minutes.', 'Long break: 15 minutes, after 4 focus sessions.'].join('\n'),
    );
  });

  it('given --focus and --short-break, when run, then those change, the others are kept, and it uploads them', async () => {
    // Arrange
    const { cli } = await withVault();

    // Act
    const report = await focusSettings(cli.services, quiet, { focus: '50', shortBreak: '10' });

    // Assert
    expect(report).toEqual({
      settings: { ...DEFAULTS, focusMinutes: 50, shortBreakMinutes: 10 },
      changed: ['focusMinutes', 'shortBreakMinutes'],
      synced: true,
    });
    expect(formatFocusSettings(report)).toBe(
      [
        'Changed the focus length and the short break, and uploaded the change.',
        'Focus: 50 minutes.',
        'Short break: 10 minutes.',
        'Long break: 15 minutes, after 4 focus sessions.',
        'They apply from the next session: a session on keeps its end.',
      ].join('\n'),
    );
    expect(await focusSettings(cli.services, quiet, {})).toMatchObject({
      settings: { ...DEFAULTS, focusMinutes: 50, shortBreakMinutes: 10 },
    });
  });

  it('given the settings changed on one computer, when another runs, then it shows them and its next session takes them (postcondition)', async () => {
    // Arrange
    const { vault, cli } = await withVault();
    const other = await deviceOf(vault);
    await focusSettings(cli.services, quiet, { focus: '45', longBreak: '30', sessions: '1' });

    // Act
    const shown = await focusSettings(other.services, quiet, {});
    const started = await focusStart(other.services, quiet, { input: false });

    // Assert
    expect(shown.settings).toEqual({
      focusMinutes: 45,
      shortBreakMinutes: 5,
      longBreakMinutes: 30,
      sessionsBeforeLongBreak: 1,
    });
    expect(Date.parse(started.session.endsAt) - Date.parse(started.session.startedAt)).toBe(45 * MINUTE);
    expect(formatFocusSettings(shown)).toContain('Long break: 30 minutes, after 1 focus session.');
  });

  it('given the values the settings hold, when run with them, then nothing changes and nothing is uploaded', async () => {
    // Arrange
    const { cli } = await withVault();

    // Act
    const report = await focusSettings(cli.services, quiet, { focus: '25', sessions: ' 4 ' });

    // Assert
    expect(report).toEqual({ settings: DEFAULTS, changed: [], synced: null });
  });

  it('given the sessions before a long break lowered to 1, when a focus session completes, then a long break of the length set is offered', async () => {
    // Arrange
    const { cli } = await withVault();
    await focusSettings(cli.services, quiet, { sessions: '1', longBreak: '20' });
    await focusStart(cli.services, quiet, { input: false });
    wait(26);

    // Act
    const report = await focus(cli.services, quiet);

    // Assert
    expect(report.offer).toMatchObject({ next: 'long-break', minutes: 20, focusSessions: 1 });
  });
});

describe('mosaic focus settings refused (UC-49 AF-01)', () => {
  it.each([
    [{ focus: '0' }, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    [{ focus: '241' }, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    [{ focus: '12.5' }, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    [{ shortBreak: '0' }, 'The short break must be a whole number of minutes, from 1 to 120.'],
    [{ shortBreak: '121' }, 'The short break must be a whole number of minutes, from 1 to 120.'],
    [{ shortBreak: 'five' }, 'The short break must be a whole number of minutes, from 1 to 120.'],
    [{ longBreak: '0' }, 'The long break must be a whole number of minutes, from 1 to 120.'],
    [{ longBreak: '500' }, 'The long break must be a whole number of minutes, from 1 to 120.'],
    [{ longBreak: '-15' }, 'The long break must be a whole number of minutes, from 1 to 120.'],
    [{ sessions: '0' }, 'The sessions before a long break must be a whole number, from 1 to 12.'],
    [{ sessions: '13' }, 'The sessions before a long break must be a whole number, from 1 to 12.'],
    [{ sessions: '' }, 'The sessions before a long break must be a whole number, from 1 to 12.'],
  ])('given %j, when run, then it is refused, exit 2, saying why, and nothing changes', async (options, message) => {
    // Arrange
    const { cli } = await withVault();

    // Act
    const refused = await focusSettings(cli.services, quiet, { focus: '30', ...options }).catch(
      (error: unknown) => error,
    );

    // Assert
    expect(refused).toMatchObject({ code: 'pomodoro-settings-invalid', message });
    expect(exitCodeFor('pomodoro-settings-invalid')).toBe(2);
    expect((await focusSettings(cli.services, quiet, {})).settings).toEqual(DEFAULTS);
  });

  it('given an agent device, when run, then it is refused, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const shown = await focusSettings(agent.services, quiet, {}).catch((error: unknown) => error);
    const changed = await focusSettings(agent.services, quiet, { focus: '50' }).catch((error: unknown) => error);

    // Assert
    for (const refused of [shown, changed]) {
      expect(refused).toMatchObject({
        code: 'agent-device-refused',
        message: 'An agent device cannot use Pomodoro. Use a full device.',
      });
    }
    expect(exitCodeFor('agent-device-refused')).toBe(8);
  });
});

describe('mosaic focus settings with a session on (UC-49 AF-02)', () => {
  it('given a focus session running, when the focus length changes, then it keeps its end; the next one takes the new length', async () => {
    // Arrange
    const { cli } = await withVault();
    const { session } = await focusStart(cli.services, quiet, { input: false });
    wait(5);

    // Act
    await focusSettings(cli.services, quiet, { focus: '50' });
    const shown = await focus(cli.services, quiet);

    // Assert
    expect(shown.session).toMatchObject({ id: session.id, endsAt: session.endsAt, state: 'running' });
    wait(21);
    await focus(cli.services, quiet);
    const next = await focusStart(cli.services, quiet, { input: false });
    expect(Date.parse(next.session.endsAt) - Date.parse(next.session.startedAt)).toBe(50 * MINUTE);
  });

  it('given a focus session paused, when the focus length changes and it resumes, then its time left is kept', async () => {
    // Arrange
    const { cli } = await withVault();
    await focusStart(cli.services, quiet, { input: false });
    wait(10);
    await focusPause(cli.services, quiet);

    // Act
    await focusSettings(cli.services, quiet, { focus: '50' });
    const resumed = await focusResume(cli.services, quiet);

    // Assert
    expect(resumed.session.remainingSeconds).toBe(15 * 60);
  });
});
