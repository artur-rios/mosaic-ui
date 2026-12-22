import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PERSONAL_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { FakeClock } from '../testing/fake-clock';
import { readFieldRecord } from '../sync/field-merge';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { pomodoroSettingsId } from '../vault/pomodoro-settings-id';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import {
  POMODORO_SETTINGS_KIND,
  PomodoroSettingsInvalidError,
  type PomodoroSettings,
  type PomodoroSettingField,
} from './pomodoro-settings';
import { POMODORO_SESSION_KIND, readSessionRecord } from './session-records';
import { PomodoroSessions, RecordStorePomodoroNotices } from './sessions';

// UC-49 (FR-PO-09): the User changes the focus and break lengths and the sessions before a long break. The vault keeps
// them in one record, synced field by field (FR-SY-06), which every full device reads: 25, 5, 15 minutes and 4 sessions
// until changed (step 1). A change is validated and saved (step 2), each value a whole number from 1 to its most (the
// owner's decision of 2026-12-12: focus 240 minutes, each break 120, 12 sessions); one outside its range is refused,
// saying why, and nothing is saved (AF-01). A session running or paused keeps its end and its length: the settings apply
// from the next session started, on every device (AF-02), and the break offered counts the sessions before a long break
// the settings say when it is offered.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const NOW = new Date('2026-12-10T09:00:00.000Z');
const MINUTE = 60_000;

const DEFAULTS: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
};

interface Device {
  id: string;
  sessions: PomodoroSessions;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
}

async function device(vault: UnlockedVault, clock: FakeClock, name: string): Promise<Device> {
  const storage = new MemorySecureStorage();
  await new VaultKeyStore(storage).save(vault.keys);
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: deviceKeys.encryptionPublicKey,
    signingPublicKey: deviceKeys.signingPublicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve({ id, signingPrivateKey: deviceKeys.signingPrivateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  // No settings given: the sessions read the vault's record, as the apps' and the CLI's do.
  const sessions = new PomodoroSessions({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    deviceId: () => Promise.resolve(id),
    notices: () => Promise.resolve(new RecordStorePomodoroNotices(store)),
    clock,
    timeZone: 'UTC',
  });
  return { id, sessions, engine, items };
}

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(NOW);
  const laptop = await device(vault, clock, 'Laptop');
  const phone = await device(vault, clock, 'Phone');
  return { vault, clock, laptop, phone };
}

/** Both devices sync until each holds the other's changes. */
async function syncBoth(...devices: Device[]): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    for (const each of devices) {
      await each.engine.sync();
    }
  }
}

async function settingsItems(on: Device) {
  return on.items.ofKind(POMODORO_SETTINGS_KIND);
}

describe('PomodoroSessions.settings (UC-49 step 1, FR-PO-09)', () => {
  it('given a vault whose settings were never changed, when they are opened, then they are 25, 5 and 15 minutes and 4 sessions, and no record is made', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const settings = await laptop.sessions.settings();

    // Assert
    expect(settings).toEqual(DEFAULTS);
    expect(await settingsItems(laptop)).toEqual([]);
  });

  it('given the defaults, when a focus session and a long break start, then they last 25 and 15 minutes', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const focus = await laptop.sessions.start({});
    const longBreak = await laptop.sessions.start({ kind: 'long-break', stopCurrent: true });

    // Assert
    expect(focus.session.endsAt).toEqual(new Date(NOW.getTime() + 25 * MINUTE));
    expect(longBreak.session.endsAt).toEqual(new Date(NOW.getTime() + 15 * MINUTE));
  });
});

describe('PomodoroSessions.changeSettings (UC-49 step 2)', () => {
  it('given the defaults, when the User changes them, then they are saved in one record of the vault, encrypted with the personal key, and read back', async () => {
    // Arrange
    const { vault, laptop } = await setUp();

    // Act
    const changed = await laptop.sessions.changeSettings({
      focusMinutes: 50,
      shortBreakMinutes: 10,
      longBreakMinutes: 30,
      sessionsBeforeLongBreak: 3,
    });

    // Assert
    const saved = { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 30, sessionsBeforeLongBreak: 3 };
    expect(changed).toEqual({
      settings: saved,
      changed: ['focusMinutes', 'shortBreakMinutes', 'longBreakMinutes', 'sessionsBeforeLongBreak'],
    });
    expect(await laptop.sessions.settings()).toEqual(saved);
    const items = await settingsItems(laptop);
    expect(items).toHaveLength(1);
    const personal = vault.keys.contentKeys.get(PERSONAL_KEY_ID) ?? new Uint8Array();
    expect(items[0]).toMatchObject({
      itemId: await pomodoroSettingsId(personal),
      name: POMODORO_SETTINGS_KIND,
      contentKeyId: PERSONAL_KEY_ID,
      pending: true,
    });
  });

  it('given one value changed, when saved, then only that field is written, the others kept as they were', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await laptop.sessions.changeSettings({ shortBreakMinutes: 10 });
    clock.advance(MINUTE);

    // Act
    const changed = await laptop.sessions.changeSettings({ focusMinutes: 45, shortBreakMinutes: 10 });

    // Assert
    expect(changed).toEqual({
      settings: { ...DEFAULTS, focusMinutes: 45, shortBreakMinutes: 10 },
      changed: ['focusMinutes'],
    });
    const [item] = await settingsItems(laptop);
    const record = readFieldRecord(item?.body ?? new Uint8Array());
    expect(record).toEqual({
      format: 1,
      fields: {
        shortBreakMinutes: { v: 10, t: NOW.getTime() },
        focusMinutes: { v: 45, t: NOW.getTime() + MINUTE },
      },
    });
  });

  it('given the values the settings hold already, when saved, then nothing is written', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const changed = await laptop.sessions.changeSettings({ ...DEFAULTS });

    // Assert
    expect(changed).toEqual({ settings: DEFAULTS, changed: [] });
    expect(await settingsItems(laptop)).toEqual([]);
  });

  it('given the settings changed on one device, when sync brings them to the other, then the other reads them and its next session takes them (postcondition)', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    await laptop.sessions.changeSettings({ focusMinutes: 50, shortBreakMinutes: 10 });

    // Act
    await syncBoth(laptop, phone);
    const read = await phone.sessions.settings();
    const { session } = await phone.sessions.start({});

    // Assert
    expect(read).toEqual({ ...DEFAULTS, focusMinutes: 50, shortBreakMinutes: 10 });
    expect(session.endsAt).toEqual(new Date(NOW.getTime() + 50 * MINUTE));
    expect(
      readSessionRecord((await phone.items.ofKind(POMODORO_SESSION_KIND))[0]?.body ?? new Uint8Array()),
    ).toMatchObject({ lengthMs: 50 * MINUTE });
  });

  it('given two devices that each change another value before they sync, when they sync, then both keep both changes, in one record', async () => {
    // Arrange: neither held a record: both make the one item the vault's settings are.
    const { laptop, phone, clock } = await setUp();
    await laptop.sessions.changeSettings({ focusMinutes: 50 });
    clock.advance(MINUTE);
    await phone.sessions.changeSettings({ sessionsBeforeLongBreak: 2 });

    // Act
    await syncBoth(laptop, phone);

    // Assert
    const both = { ...DEFAULTS, focusMinutes: 50, sessionsBeforeLongBreak: 2 };
    expect(await laptop.sessions.settings()).toEqual(both);
    expect(await phone.sessions.settings()).toEqual(both);
    expect(await settingsItems(laptop)).toHaveLength(1);
    expect(await settingsItems(phone)).toHaveLength(1);
  });

  it('given two devices that change the same value before they sync, when they sync, then the later change wins on both (FR-SY-06)', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    await laptop.sessions.changeSettings({ focusMinutes: 50 });
    await syncBoth(laptop, phone);
    clock.advance(MINUTE);
    await phone.sessions.changeSettings({ focusMinutes: 30 });
    clock.advance(MINUTE);
    await laptop.sessions.changeSettings({ focusMinutes: 40 });

    // Act
    await syncBoth(laptop, phone);

    // Assert
    expect((await laptop.sessions.settings()).focusMinutes).toBe(40);
    expect((await phone.sessions.settings()).focusMinutes).toBe(40);
  });

  it('given a device whose clock is behind the change it holds, when it changes the value, then its change still wins', async () => {
    // Arrange: the phone's change was made at 09:10 by its clock; the laptop's reads 09:00.
    const { laptop, phone, clock } = await setUp();
    clock.advance(10 * MINUTE);
    await phone.sessions.changeSettings({ focusMinutes: 30 });
    await syncBoth(phone, laptop);
    clock.set(NOW);

    // Act
    await laptop.sessions.changeSettings({ focusMinutes: 35 });
    await syncBoth(laptop, phone);

    // Assert
    expect((await phone.sessions.settings()).focusMinutes).toBe(35);
  });

  it('given a record holding values this version cannot take, when read, then those fields read as their defaults', async () => {
    // Arrange
    const { laptop } = await setUp();
    const body = new TextEncoder().encode(
      JSON.stringify({
        format: 1,
        fields: {
          focusMinutes: { v: 0, t: 1 },
          shortBreakMinutes: { v: 'ten', t: 1 },
          longBreakMinutes: { v: 2.5, t: 1 },
          sessionsBeforeLongBreak: { v: 6, t: 1 },
        },
      }),
    );
    await laptop.engine.save({
      itemId: crypto.randomUUID(),
      kind: POMODORO_SETTINGS_KIND,
      name: POMODORO_SETTINGS_KIND,
      body,
    });

    // Act
    const read = await laptop.sessions.settings();

    // Assert
    expect(read).toEqual({ ...DEFAULTS, sessionsBeforeLongBreak: 6 });
  });
});

describe('PomodoroSessions.changeSettings refused (UC-49 AF-01)', () => {
  const cases: [PomodoroSettingField, number, string][] = [
    ['focusMinutes', 0, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['focusMinutes', -5, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['focusMinutes', 241, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['focusMinutes', 25.5, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['shortBreakMinutes', 0, 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['shortBreakMinutes', 121, 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['shortBreakMinutes', 4.5, 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['longBreakMinutes', 0, 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['longBreakMinutes', 121, 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['longBreakMinutes', Number.NaN, 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['sessionsBeforeLongBreak', 0, 'The sessions before a long break must be a whole number, from 1 to 12.'],
    ['sessionsBeforeLongBreak', 13, 'The sessions before a long break must be a whole number, from 1 to 12.'],
    ['sessionsBeforeLongBreak', 2.5, 'The sessions before a long break must be a whole number, from 1 to 12.'],
  ];

  it.each(cases)(
    'given %s of %d, when saved, then it is refused saying why, and nothing is saved',
    async (field, value, message) => {
      // Arrange
      const { laptop } = await setUp();

      // Act
      const refused = await laptop.sessions.changeSettings({ [field]: value }).catch((error: unknown) => error);

      // Assert
      expect(refused).toBeInstanceOf(PomodoroSettingsInvalidError);
      expect(refused).toMatchObject({ code: 'pomodoro-settings-invalid', message, problems: [{ field, message }] });
      expect(await settingsItems(laptop)).toEqual([]);
      expect(await laptop.sessions.settings()).toEqual(DEFAULTS);
    },
  );

  it('given the largest and smallest values, when saved, then they are taken', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const most = await laptop.sessions.changeSettings({
      focusMinutes: 240,
      shortBreakMinutes: 120,
      longBreakMinutes: 120,
      sessionsBeforeLongBreak: 12,
    });
    const least = await laptop.sessions.changeSettings({
      focusMinutes: 1,
      shortBreakMinutes: 1,
      longBreakMinutes: 1,
      sessionsBeforeLongBreak: 1,
    });

    // Assert
    expect(most.settings).toEqual({
      focusMinutes: 240,
      shortBreakMinutes: 120,
      longBreakMinutes: 120,
      sessionsBeforeLongBreak: 12,
    });
    expect(least.settings).toEqual({
      focusMinutes: 1,
      shortBreakMinutes: 1,
      longBreakMinutes: 1,
      sessionsBeforeLongBreak: 1,
    });
  });

  it('given two values out of range, when saved, then both are said, in the form’s order, and nothing is saved', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const refused = await laptop.sessions
      .changeSettings({ sessionsBeforeLongBreak: 0, focusMinutes: 300, longBreakMinutes: 20 })
      .catch((error: unknown) => error);

    // Assert
    expect(refused).toMatchObject({
      message:
        'The focus length must be a whole number of minutes, from 1 to 240. The sessions before a long break must be a whole number, from 1 to 12.',
      problems: [{ field: 'focusMinutes' }, { field: 'sessionsBeforeLongBreak' }],
    });
    expect(await settingsItems(laptop)).toEqual([]);
  });

  it('given an agent device, when the settings are read or changed, then it is refused: Pomodoro is a full device’s (§7)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const agent = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      deviceId: () => Promise.resolve(laptop.id),
    });

    // Act
    const read = await agent.settings().catch((error: unknown) => error);
    const changed = await agent.changeSettings({ focusMinutes: 50 }).catch((error: unknown) => error);

    // Assert
    expect(read).toBeInstanceOf(AgentDeviceRefusedError);
    expect(changed).toBeInstanceOf(AgentDeviceRefusedError);
    expect((changed as Error).message).toBe('An agent device cannot use Pomodoro. Use a full device.');
    expect(await settingsItems(laptop)).toEqual([]);
  });
});

describe('a session on while the settings change (UC-49 AF-02)', () => {
  it('given a focus session running, when the focus length changes on another device, then it keeps its end and length; the next one takes the new length', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    await syncBoth(laptop, phone);
    clock.advance(5 * MINUTE);

    // Act
    await phone.sessions.changeSettings({ focusMinutes: 50 });
    await syncBoth(phone, laptop);

    // Assert
    const current = await laptop.sessions.current();
    expect(current?.endsAt).toEqual(new Date(NOW.getTime() + 25 * MINUTE));
    expect(readSessionRecord((await laptop.items.get(session.id))?.body ?? new Uint8Array())).toMatchObject({
      lengthMs: 25 * MINUTE,
      endsAt: NOW.getTime() + 25 * MINUTE,
    });
    clock.advance(21 * MINUTE);
    await laptop.sessions.complete();
    const next = await laptop.sessions.start({});
    expect(next.session.endsAt).toEqual(new Date(NOW.getTime() + (26 + 50) * MINUTE));
  });

  it('given a focus session paused, when the focus length changes and it resumes, then it keeps its time left and its length', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.advance(10 * MINUTE);
    await laptop.sessions.pause();

    // Act
    await laptop.sessions.changeSettings({ focusMinutes: 50 });
    clock.advance(3 * MINUTE);
    const resumed = await laptop.sessions.resume();

    // Assert: 15 minutes were left at the pause, and still are.
    expect(resumed.endsAt).toEqual(new Date(NOW.getTime() + (13 + 15) * MINUTE));
    expect(readSessionRecord((await laptop.items.get(session.id))?.body ?? new Uint8Array())).toMatchObject({
      lengthMs: 25 * MINUTE,
    });
  });
});

describe('the break offered with the settings changed (UC-49 with UC-47 step 4, FR-PO-08)', () => {
  it('given two focus sessions completed today, when the sessions before a long break go from 4 to 2, then the offer is a long break of the new length', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 2; each += 1) {
      await laptop.sessions.start({});
      clock.advance(26 * MINUTE);
      await laptop.sessions.complete();
    }
    const before = await laptop.sessions.offer();

    // Act
    await laptop.sessions.changeSettings({ sessionsBeforeLongBreak: 2, longBreakMinutes: 20 });
    const after = await laptop.sessions.offer();

    // Assert
    expect(before).toMatchObject({ next: 'short-break', minutes: 5, focusSessions: 2 });
    expect(after).toMatchObject({ next: 'long-break', minutes: 20, focusSessions: 2 });
    const { session } = await laptop.sessions.start({ kind: 'long-break' });
    expect(session.endsAt).toEqual(new Date(clock.now().getTime() + 20 * MINUTE));
  });

  it('given three focus sessions completed today and 3 before a long break, when the setting goes up to 6, then a short break is offered', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await laptop.sessions.changeSettings({ sessionsBeforeLongBreak: 3 });
    for (let each = 0; each < 3; each += 1) {
      await laptop.sessions.start({});
      clock.advance(26 * MINUTE);
      await laptop.sessions.complete();
    }

    // Act
    const before = await laptop.sessions.offer();
    await laptop.sessions.changeSettings({ sessionsBeforeLongBreak: 6, shortBreakMinutes: 7 });
    const after = await laptop.sessions.offer();

    // Assert
    expect(before).toMatchObject({ next: 'long-break', minutes: 15, focusSessions: 3 });
    expect(after).toMatchObject({ next: 'short-break', minutes: 7, focusSessions: 3 });
  });
});
