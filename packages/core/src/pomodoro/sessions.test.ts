import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { FakeClock } from '../testing/fake-clock';
import { TaskNotFoundError } from '../projects/task-fields';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { changeSessionRecord, readSessionRecord, POMODORO_SESSION_KIND } from './session-records';
import {
  isActive,
  PomodoroSessions,
  RecordStorePomodoroNotices,
  remainingMs,
  SessionRunningError,
  type PomodoroSession,
} from './sessions';

// UC-45 (FR-PO-01 to FR-PO-05): the User starts a focus session, alone or for a work item; it runs until its end time,
// now plus the focus length, which every device keeps and counts down from (FR-PO-03); at most one session runs or is
// paused per vault (FR-PO-05): a second start asks to stop the first (AF-01). Started offline, it syncs later (AF-02).
// Two sessions started offline on two devices are settled on every device alike: the later start keeps running, the
// earlier is stopped, never completed, and its device says why (the owner's decision of 2026-12-10).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const NOW = new Date('2026-12-10T09:00:00.000Z');
const MINUTE = 60_000;

interface Device {
  id: string;
  sessions: PomodoroSessions;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
}

const TASKS = new Map([['task-1', { id: 'task-1', title: 'Write the report' }]]);

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  name: string,
  options: { focusMinutes?: number; id?: string } = {},
): Promise<Device> {
  const storage = new MemorySecureStorage();
  await new VaultKeyStore(storage).save(vault.keys);
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = options.id ?? crypto.randomUUID();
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
  const focusMinutes = options.focusMinutes ?? 25;
  const sessions = new PomodoroSessions({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    settings: () => ({
      read: () =>
        Promise.resolve({ focusMinutes, shortBreakMinutes: 5, longBreakMinutes: 15, sessionsBeforeLongBreak: 4 }),
    }),
    workItems: () => ({ task: (taskId: string) => Promise.resolve(TASKS.get(taskId) ?? null) }),
    deviceId: () => Promise.resolve(id),
    deviceName: (deviceId) => engine.deviceName(deviceId),
    notices: () => Promise.resolve(new RecordStorePomodoroNotices(store)),
    clock,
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

/** Both devices sync until each holds the other's changes, then settle, as the apps do after each sync. */
async function syncBoth(...devices: Device[]): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    for (const each of devices) {
      await each.engine.sync();
      await each.sessions.settle();
    }
  }
}

async function records(on: Device) {
  return (await on.items.ofKind(POMODORO_SESSION_KIND)).map((item) => ({
    id: item.itemId,
    ...readSessionRecord(item.body),
  }));
}

describe('PomodoroSessions.start (UC-45 main flow, FR-PO-01 to FR-PO-03)', () => {
  it('given no session, when Focus is pressed, then a focus session runs on its own until now plus the focus length, saved under its kind alone', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const { session, stopped } = await laptop.sessions.start({});

    // Assert
    expect(session).toMatchObject({
      kind: 'focus',
      workItem: null,
      state: 'running',
      startedAt: NOW,
      endsAt: new Date(NOW.getTime() + 25 * MINUTE),
      pausedAt: null,
      deviceId: laptop.id,
      startedHere: true,
    });
    expect(stopped).toEqual([]);
    const [item] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    expect(item?.name).toBe(POMODORO_SESSION_KIND);
    expect(item?.pending).toBe(true);
    expect(await laptop.sessions.current()).toEqual(session);
  });

  it('given a work item, when ▶ is pressed on it, then the session is tied to it and names it', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const { session } = await laptop.sessions.start({ workItemId: 'task-1' });

    // Assert
    expect(session.workItem).toEqual({ id: 'task-1', title: 'Write the report' });
    expect((await records(laptop))[0]).toMatchObject({ workItemId: 'task-1' });
  });

  it('given a focus length other than 25 minutes in the settings, when a session starts, then it lasts that long', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(NOW);
    const laptop = await device(vault, clock, 'Laptop', { focusMinutes: 50 });

    // Act
    const { session } = await laptop.sessions.start({});

    // Assert
    expect(session.endsAt).toEqual(new Date(NOW.getTime() + 50 * MINUTE));
  });

  it('given a work item no task has, when ▶ is pressed, then it is refused and nothing starts', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const refused = await laptop.sessions.start({ workItemId: 'gone' }).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(TaskNotFoundError);
    expect(await laptop.sessions.current()).toBeNull();
  });

  it('given an agent device, when a session is started or read, then it is refused: Pomodoro is a full device’s (§7)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      deviceId: () => Promise.resolve(laptop.id),
    });

    // Act
    const started = await sessions.start({}).catch((error: unknown) => error);
    const read = await sessions.current().catch((error: unknown) => error);

    // Assert
    expect(started).toBeInstanceOf(AgentDeviceRefusedError);
    expect((started as Error).message).toBe('An agent device cannot use Pomodoro. Use a full device.');
    expect(read).toBeInstanceOf(AgentDeviceRefusedError);
    expect(await laptop.items.ofKind(POMODORO_SESSION_KIND)).toEqual([]);
  });

  it('given the default settings, when a session starts without settings given, then it lasts 25 minutes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve() },
      deviceId: () => Promise.resolve(null),
      clock: { now: () => NOW },
    });

    // Act
    const { session } = await sessions.start({});

    // Assert
    expect(session.endsAt).toEqual(new Date(NOW.getTime() + 25 * MINUTE));
    expect(session).toMatchObject({ deviceId: null, startedHere: false });
  });
});

describe('the time left (FR-PO-03)', () => {
  const running: PomodoroSession = {
    id: 's',
    kind: 'focus',
    workItem: null,
    startedAt: NOW,
    endsAt: new Date(NOW.getTime() + 25 * MINUTE),
    pausedAt: null,
    state: 'running',
    deviceId: null,
    startedHere: false,
    supersededBy: null,
  };

  it.each([
    ['running, 10 minutes in', running, 10 * MINUTE, 15 * MINUTE, true],
    ['running, past its end', running, 30 * MINUTE, 0, false],
    [
      'paused 5 minutes in, read later',
      { ...running, state: 'paused', pausedAt: new Date(NOW.getTime() + 5 * MINUTE) },
      60 * MINUTE,
      20 * MINUTE,
      true,
    ],
    ['stopped', { ...running, state: 'stopped' }, MINUTE, 0, false],
  ] as const)(
    'given a session %s, when the time left is computed from the clock, then it is right',
    (_, session, after, left, active) => {
      // Arrange
      const now = new Date(NOW.getTime() + after);

      // Act
      const remaining = remainingMs(session, now);

      // Assert
      expect(remaining).toBe(left);
      expect(isActive(session, now)).toBe(active);
    },
  );
});

describe('PomodoroSessions.start with a session already on (UC-45 AF-01, FR-PO-05)', () => {
  it('given a session running, when another is started without stopping it, then it asks: nothing changes, the running one named', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session: running } = await laptop.sessions.start({ workItemId: 'task-1' });
    clock.advance(5 * MINUTE);

    // Act
    const refused = await laptop.sessions.start({}).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(SessionRunningError);
    expect((refused as SessionRunningError).code).toBe('pomodoro-session-running');
    expect((refused as SessionRunningError).session).toEqual(running);
    expect(await records(laptop)).toHaveLength(1);
    expect(await laptop.sessions.current()).toEqual(running);
  });

  it('given a session running, when the User says yes, then it is stopped, not completed, and the new one runs', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session: first } = await laptop.sessions.start({});
    clock.advance(5 * MINUTE);

    // Act
    const { session, stopped } = await laptop.sessions.start({ workItemId: 'task-1', stopCurrent: true });

    // Assert
    expect(stopped).toEqual([{ ...first, state: 'stopped' }]);
    expect(session).toMatchObject({ state: 'running', workItem: { id: 'task-1' } });
    expect(await laptop.sessions.current()).toEqual(session);
    const kept = await records(laptop);
    expect(kept.find(({ id }) => id === first.id)).toMatchObject({ state: 'stopped', supersededBy: null });
  });

  it('given a session paused, when another is started, then it asks too (AF-01: running or paused)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    const [item] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    await laptop.engine.save({
      itemId: session.id,
      kind: POMODORO_SESSION_KIND,
      name: POMODORO_SESSION_KIND,
      body: changeSessionRecord(item?.body ?? new Uint8Array(), { state: 'paused', pausedAt: NOW.getTime() }, 1),
    });
    clock.advance(60 * MINUTE);

    // Act
    const refused = await laptop.sessions.start({}).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(SessionRunningError);
  });

  it('given a session whose end has passed, when another starts, then nothing is asked and the ended one is left for its completion (UC-47)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session: ended } = await laptop.sessions.start({});
    clock.advance(30 * MINUTE);

    // Act
    const { session, stopped } = await laptop.sessions.start({});

    // Assert
    expect(stopped).toEqual([]);
    expect(await laptop.sessions.current()).toEqual(session);
    expect(await laptop.sessions.settle()).toEqual([]);
    expect((await records(laptop)).find(({ id }) => id === ended.id)).toMatchObject({ state: 'running' });
  });

  it('given a session whose end has passed and no other, when the current one is read, then it is that one, with no time left', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.advance(30 * MINUTE);

    // Act
    const current = await laptop.sessions.current();

    // Assert
    expect(current).toEqual(session);
    expect(remainingMs(session, clock.now())).toBe(0);
  });
});

describe('PomodoroSessions across devices (UC-45 step 3, AF-02)', () => {
  it('given a session started offline on the laptop, when it syncs later, then the phone shows it with the same end time', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session } = await laptop.sessions.start({ workItemId: 'task-1' });
    clock.advance(3 * MINUTE);

    // Act
    await syncBoth(laptop, phone);
    const shown = await phone.sessions.current();

    // Assert
    expect(shown).toEqual({ ...session, startedHere: false });
    expect(shown === null ? null : remainingMs(shown, clock.now())).toBe(22 * MINUTE);
  });

  it('given a session synced to the phone, when the phone starts another, then it asks there too (FR-PO-05 per vault)', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    await laptop.sessions.start({});
    await syncBoth(laptop, phone);

    // Act
    const refused = await phone.sessions.start({}).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(SessionRunningError);
  });
});

describe('two sessions started offline on two devices (the owner’s decision of 2026-12-10)', () => {
  it.each([
    ['the laptop first, the phone later', 'laptop'],
    ['the phone first, the laptop later', 'phone'],
  ] as const)(
    'given %s, when both sync, then the later start runs everywhere and the earlier is stopped, never completed',
    async (_, first) => {
      // Arrange
      const { laptop, phone, clock } = await setUp();
      const [early, late] = first === 'laptop' ? [laptop, phone] : [phone, laptop];
      const { session: earlier } = await early.sessions.start({ workItemId: 'task-1' });
      clock.advance(2 * MINUTE);
      const { session: later } = await late.sessions.start({});
      clock.advance(MINUTE);

      // Act
      await syncBoth(early, late);

      // Assert
      for (const each of [laptop, phone]) {
        expect((await each.sessions.current())?.id).toBe(later.id);
        const kept = await records(each);
        expect(kept.find(({ id }) => id === earlier.id)).toMatchObject({ state: 'stopped', supersededBy: later.id });
        expect(kept.find(({ id }) => id === later.id)).toMatchObject({ state: 'running', supersededBy: null });
      }
    },
  );

  it('given both started at the same instant, when each reads before syncing its settlement, then both agree on the one of the greater id', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(NOW);
    const laptop = await device(vault, clock, 'Laptop');
    const phone = await device(vault, clock, 'Phone');
    const a = await laptop.sessions.start({});
    const b = await phone.sessions.start({});
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();
    const winner = a.session.id > b.session.id ? a.session.id : b.session.id;
    const loser = winner === a.session.id ? b.session.id : a.session.id;

    // Act
    const onLaptop = await laptop.sessions.current();
    const onPhone = await phone.sessions.current();
    const stoppedOnLaptop = await laptop.sessions.settle();
    const stoppedOnPhone = await phone.sessions.settle();

    // Assert
    expect(onLaptop?.id).toBe(winner);
    expect(onPhone?.id).toBe(winner);
    expect(stoppedOnLaptop.map(({ id }) => id)).toEqual([loser]);
    expect(stoppedOnPhone.map(({ id }) => id)).toEqual([loser]);
  });

  it('given the earlier session ended before the later started, when both sync, then neither is stopped: they never overlapped', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session: earlier } = await laptop.sessions.start({});
    clock.advance(30 * MINUTE);
    const { session: later } = await phone.sessions.start({});

    // Act
    await syncBoth(laptop, phone);

    // Assert
    const kept = await records(phone);
    expect(kept.find(({ id }) => id === earlier.id)).toMatchObject({ state: 'running', supersededBy: null });
    expect((await phone.sessions.current())?.id).toBe(later.id);
  });

  it('given the laptop’s session stopped by the phone’s later start, when the laptop reads why, then it names the phone, until dismissed', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session: earlier } = await laptop.sessions.start({});
    clock.advance(2 * MINUTE);
    const { session: later } = await phone.sessions.start({});
    await syncBoth(laptop, phone);

    // Act
    const notice = await laptop.sessions.superseded();
    const onPhone = await phone.sessions.superseded();
    await laptop.sessions.dismissSuperseded(earlier.id);
    const dismissed = await laptop.sessions.superseded();

    // Assert
    expect(notice).toMatchObject({
      session: { id: earlier.id, state: 'stopped', supersededBy: later.id },
      by: { id: later.id, deviceName: 'Phone', startedAt: later.startedAt },
    });
    expect(onPhone).toBeNull();
    expect(dismissed).toBeNull();
  });

  it('given the laptop started another session since its own was stopped, when it reads why, then there is nothing to say', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    await laptop.sessions.start({});
    clock.advance(2 * MINUTE);
    await phone.sessions.start({});
    await syncBoth(laptop, phone);
    clock.advance(MINUTE);
    await laptop.sessions.start({ stopCurrent: true });

    // Act
    const notice = await laptop.sessions.superseded();

    // Assert
    expect(notice).toBeNull();
  });

  it('given a session stopped by the User (AF-01), when its device reads why, then there is nothing to say', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await laptop.sessions.start({});
    clock.advance(MINUTE);
    await laptop.sessions.start({ stopCurrent: true });

    // Act
    const notice = await laptop.sessions.superseded();

    // Assert
    expect(notice).toBeNull();
  });
});
