import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { FakeClock } from '../testing/fake-clock';
import { TaskNotFoundError } from '../projects/task-fields';
import { readFieldRecord } from '../sync/field-merge';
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
  SessionAlreadyPausedError,
  SessionNotOnError,
  SessionNotPausedError,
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

  it('given a focus length of 50 minutes, when a session starts, paused and resumed later, then its record keeps 50 minutes as its length (UC-48)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(NOW);
    const laptop = await device(vault, clock, 'Laptop', { focusMinutes: 50 });

    // Act
    const { session } = await laptop.sessions.start({});
    clock.advance(10 * MINUTE);
    await laptop.sessions.pause();
    clock.advance(7 * MINUTE);
    await laptop.sessions.resume();

    // Assert: the end moved by the pause; the length did not.
    expect(await records(laptop)).toMatchObject([
      { id: session.id, lengthMs: 50 * MINUTE, endsAt: NOW.getTime() + 57 * MINUTE, state: 'running' },
    ]);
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

// UC-46 (FR-PO-06, FR-PO-07): the User pauses, resumes or stops the session on from any full device. A pause keeps the
// time left from its pause time (step 1); a resume sets a new end, now plus the time left at the pause (step 2); a stop
// marks it stopped, never counted (step 3). Every change syncs (step 4); two devices changing it at once, the later
// change wins (AF-01), each change writing the state and the pause time together, so every device ends with one
// consistent session: paused exactly while it has a pause time. A device offline applies the state once it syncs
// (AF-02).

/** Whether a session's record holds together: paused exactly while it has a pause time. */
function consistent(record: { state?: string; pausedAt?: number | null }): boolean {
  return (record.state === 'paused') === (record.pausedAt !== null && record.pausedAt !== undefined);
}

describe('PomodoroSessions.pause, resume and stop (UC-46 main flow, FR-PO-06)', () => {
  it('given a session running, when it is paused, then it records the pause time and keeps the time left from it (step 1)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.advance(5 * MINUTE);

    // Act
    const paused = await laptop.sessions.pause();
    clock.advance(30 * MINUTE);

    // Assert
    expect(paused).toEqual({ ...session, state: 'paused', pausedAt: new Date(NOW.getTime() + 5 * MINUTE) });
    const current = await laptop.sessions.current();
    expect(current).toEqual(paused);
    expect(current === null ? null : remainingMs(current, clock.now())).toBe(20 * MINUTE);
    expect(current === null ? null : isActive(current, clock.now())).toBe(true);
    const [item] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    expect(item?.pending).toBe(true);
  });

  it('given a session paused, when it is resumed, then it runs again until now plus the time left at the pause (step 2)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({ workItemId: 'task-1' });
    clock.advance(5 * MINUTE);
    await laptop.sessions.pause();
    clock.advance(10 * MINUTE);

    // Act
    const resumed = await laptop.sessions.resume();

    // Assert
    expect(resumed).toEqual({
      ...session,
      state: 'running',
      pausedAt: null,
      endsAt: new Date(NOW.getTime() + 35 * MINUTE),
    });
    expect(await laptop.sessions.current()).toEqual(resumed);
    expect(remainingMs(resumed, clock.now())).toBe(20 * MINUTE);
    const [record] = await records(laptop);
    expect(record).toMatchObject({ state: 'running', pausedAt: null, endsAt: NOW.getTime() + 35 * MINUTE });
  });

  it.each([
    ['running', false],
    ['paused', true],
  ])(
    'given a session %s, when it is stopped, then it is stopped, never counted, and none is on (step 3)',
    async (_, pause) => {
      // Arrange
      const { laptop, clock } = await setUp();
      const { session } = await laptop.sessions.start({});
      clock.advance(5 * MINUTE);
      if (pause) {
        await laptop.sessions.pause();
        clock.advance(MINUTE);
      }

      // Act
      const stopped = await laptop.sessions.stop();

      // Assert
      expect(stopped).toEqual({ ...session, state: 'stopped', pausedAt: null });
      expect(isActive(stopped, clock.now())).toBe(false);
      expect(await laptop.sessions.current()).toBeNull();
      const [record] = await records(laptop);
      expect(record).toMatchObject({ state: 'stopped', pausedAt: null, supersededBy: null });
      expect(await laptop.sessions.superseded()).toBeNull();
    },
  );

  it('given a session stopped, when another is started, then nothing is asked', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await laptop.sessions.start({});
    await laptop.sessions.stop();
    clock.advance(MINUTE);

    // Act
    const { stopped } = await laptop.sessions.start({});

    // Assert
    expect(stopped).toEqual([]);
  });

  it('given the session shown, when it is paused, resumed or stopped by its id, then that session changes', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.advance(MINUTE);

    // Act
    const paused = await laptop.sessions.pause(session.id);
    const resumed = await laptop.sessions.resume(session.id);
    const stopped = await laptop.sessions.stop(session.id);

    // Assert
    expect([paused.state, resumed.state, stopped.state]).toEqual(['paused', 'running', 'stopped']);
  });
});

describe('PomodoroSessions.pause, resume and stop refused (UC-46 preconditions)', () => {
  it.each(['pause', 'resume', 'stop'] as const)(
    'given no session, when %s is asked, then it is refused: no focus session is on',
    async (action) => {
      // Arrange
      const { laptop } = await setUp();

      // Act
      const refused = await laptop.sessions[action]().catch((error: unknown) => error);

      // Assert
      expect(refused).toBeInstanceOf(SessionNotOnError);
      expect((refused as SessionNotOnError).code).toBe('pomodoro-session-not-on');
      expect((refused as Error).message).toBe('No focus session is on.');
      expect(await laptop.items.ofKind(POMODORO_SESSION_KIND)).toEqual([]);
    },
  );

  it.each(['pause', 'stop'] as const)(
    'given a session whose end has passed, when %s is asked, then it is refused and left for its completion (UC-47)',
    async (action) => {
      // Arrange
      const { laptop, clock } = await setUp();
      await laptop.sessions.start({});
      clock.advance(30 * MINUTE);

      // Act
      const refused = await laptop.sessions[action]().catch((error: unknown) => error);

      // Assert
      expect(refused).toBeInstanceOf(SessionNotOnError);
      expect(await records(laptop)).toMatchObject([{ state: 'running', pausedAt: null }]);
    },
  );

  it.each(['pause', 'resume', 'stop'] as const)(
    'given the session shown was stopped meanwhile, when %s is asked by its id, then it is refused: it is not on',
    async (action) => {
      // Arrange
      const { laptop, clock } = await setUp();
      const { session: shown } = await laptop.sessions.start({});
      clock.advance(MINUTE);
      await laptop.sessions.start({ stopCurrent: true });

      // Act
      const refused = await laptop.sessions[action](shown.id).catch((error: unknown) => error);

      // Assert
      expect(refused).toBeInstanceOf(SessionNotOnError);
      expect((refused as Error).message).toBe('That focus session is not on any more: it was stopped or has ended.');
    },
  );

  it('given a session paused, when it is paused again, then it is refused and its pause time kept', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await laptop.sessions.start({});
    clock.advance(MINUTE);
    const paused = await laptop.sessions.pause();
    clock.advance(MINUTE);

    // Act
    const refused = await laptop.sessions.pause().catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(SessionAlreadyPausedError);
    expect((refused as SessionAlreadyPausedError).code).toBe('pomodoro-session-already-paused');
    expect((refused as Error).message).toBe('The focus session is paused already.');
    expect(await laptop.sessions.current()).toEqual(paused);
  });

  it('given a session running, when it is resumed, then it is refused and its end kept', async () => {
    // Arrange
    const { laptop } = await setUp();
    const { session } = await laptop.sessions.start({});

    // Act
    const refused = await laptop.sessions.resume().catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(SessionNotPausedError);
    expect((refused as SessionNotPausedError).code).toBe('pomodoro-session-not-paused');
    expect((refused as Error).message).toBe('The focus session is not paused: it is running.');
    expect(await laptop.sessions.current()).toEqual(session);
  });

  it('given an agent device, when a session is paused, resumed or stopped, then it is refused: Pomodoro is a full device’s (§7)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.sessions.start({});
    const before = await records(laptop);
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      deviceId: () => Promise.resolve(laptop.id),
    });

    // Act
    const refused = await Promise.all([
      sessions.pause().catch((error: unknown) => error),
      sessions.resume().catch((error: unknown) => error),
      sessions.stop().catch((error: unknown) => error),
    ]);

    // Assert
    for (const each of refused) {
      expect(each).toBeInstanceOf(AgentDeviceRefusedError);
    }
    expect(await records(laptop)).toEqual(before);
  });
});

describe('a session stopped by a start keeps no pause time (UC-45 AF-01 and the settlement, with UC-46)', () => {
  it('given a session paused, when the User stops it to start another, then the stopped one keeps no pause time', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session: first } = await laptop.sessions.start({});
    clock.advance(MINUTE);
    await laptop.sessions.pause();
    clock.advance(MINUTE);

    // Act
    const { stopped } = await laptop.sessions.start({ stopCurrent: true });

    // Assert
    expect(stopped).toMatchObject([{ id: first.id, state: 'stopped', pausedAt: null }]);
    const kept = await records(laptop);
    expect(kept.find(({ id }) => id === first.id)).toMatchObject({ state: 'stopped', pausedAt: null });
  });

  it('given the laptop’s session paused and a later one started offline on the phone, when both sync, then the paused one is stopped with no pause time', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session: earlier } = await laptop.sessions.start({});
    clock.advance(MINUTE);
    await laptop.sessions.pause();
    clock.advance(MINUTE);
    const { session: later } = await phone.sessions.start({});

    // Act
    await syncBoth(laptop, phone);

    // Assert
    for (const each of [laptop, phone]) {
      expect((await each.sessions.current())?.id).toBe(later.id);
      const kept = await records(each);
      expect(kept.find(({ id }) => id === earlier.id)).toMatchObject({
        state: 'stopped',
        pausedAt: null,
        supersededBy: later.id,
      });
    }
  });
});

describe('a session changed across devices (UC-46 step 4, AF-01, AF-02, FR-PO-07)', () => {
  it('given a session the phone shows, when the laptop pauses it and both sync, then the phone shows it paused with the same time left (step 4)', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    await laptop.sessions.start({});
    await syncBoth(laptop, phone);
    clock.advance(5 * MINUTE);
    const paused = await laptop.sessions.pause();

    // Act
    await syncBoth(laptop, phone);
    clock.advance(10 * MINUTE);
    const shown = await phone.sessions.current();

    // Assert
    expect(shown).toEqual({ ...paused, startedHere: false });
    expect(shown === null ? null : remainingMs(shown, clock.now())).toBe(20 * MINUTE);
  });

  it('given the phone offline while the laptop paused, resumed and stopped sessions, when it reconnects, then it applies the session’s state as it is (AF-02)', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session: first } = await laptop.sessions.start({});
    await syncBoth(laptop, phone);
    clock.advance(MINUTE);
    await laptop.sessions.pause();
    await laptop.engine.sync();
    clock.advance(MINUTE);
    await laptop.sessions.resume();
    await laptop.engine.sync();
    const onPhoneBefore = await phone.sessions.current();

    // Act
    await syncBoth(phone);
    const onPhone = await phone.sessions.current();

    // Assert
    expect(onPhoneBefore).toMatchObject({ id: first.id, state: 'running', endsAt: first.endsAt });
    expect(onPhone).toEqual({ ...(await laptop.sessions.current()), startedHere: false });
    expect(onPhone).toMatchObject({
      state: 'running',
      pausedAt: null,
      endsAt: new Date(first.endsAt.getTime() + MINUTE),
    });
  });

  it('given the phone paused it offline, when it reconnects, then the laptop shows it paused (AF-02)', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    await laptop.sessions.start({});
    await syncBoth(laptop, phone);
    clock.advance(MINUTE);
    const paused = await phone.sessions.pause();
    clock.advance(MINUTE);
    const onLaptopBefore = await laptop.sessions.current();

    // Act
    await syncBoth(phone, laptop);

    // Assert
    expect(onLaptopBefore?.state).toBe('running');
    expect(await laptop.sessions.current()).toEqual({ ...paused, startedHere: true });
  });

  type Change = 'pause' | 'resume' | 'stop';
  it.each([
    ['running', 'pause', 'stop', { state: 'stopped', pausedAt: null }],
    ['running', 'stop', 'pause', { state: 'paused', pausedAt: 'later' }],
    ['running', 'pause', 'pause', { state: 'paused', pausedAt: 'later' }],
    ['paused', 'resume', 'stop', { state: 'stopped', pausedAt: null }],
    ['paused', 'stop', 'resume', { state: 'running', pausedAt: null, endsAt: 'resumed' }],
    ['paused', 'resume', 'resume', { state: 'running', pausedAt: null, endsAt: 'resumed' }],
  ] as const)(
    'given a session %s, when one device makes a %s and the other a %s a minute later, offline, then both sync to the later change, consistent everywhere (AF-01)',
    async (start, earlier: Change, later: Change, expected) => {
      for (const [first, second] of [
        ['laptop', 'phone'],
        ['phone', 'laptop'],
      ] as const) {
        // Arrange
        const devices = await setUp();
        const { clock } = devices;
        const { session } = await devices.laptop.sessions.start({});
        clock.advance(5 * MINUTE);
        if (start === 'paused') {
          await devices.laptop.sessions.pause();
          clock.advance(5 * MINUTE);
        }
        await syncBoth(devices.laptop, devices.phone);
        clock.advance(MINUTE);
        await devices[first].sessions[earlier]();
        clock.advance(MINUTE);
        const laterAt = clock.now().getTime();
        await devices[second].sessions[later]();

        // Act
        await syncBoth(devices[first], devices[second]);

        // Assert
        const want: Record<string, unknown> = { ...expected };
        if (expected.pausedAt === 'later') {
          want.pausedAt = laterAt;
        }
        if ('endsAt' in expected) {
          // Paused with 20 minutes left: resumed at the later change, it ends 20 minutes after it.
          want.endsAt = laterAt + 20 * MINUTE;
        }
        for (const each of [devices.laptop, devices.phone]) {
          const [record] = await records(each);
          expect(record).toMatchObject(want);
          expect(consistent(record ?? {})).toBe(true);
          expect((await each.sessions.current())?.id ?? null).toBe(expected.state === 'stopped' ? null : session.id);
        }
        expect(await records(devices.laptop)).toEqual(await records(devices.phone));
      }
    },
  );

  it.each([
    ['running', 'pause', 'stop'],
    ['paused', 'resume', 'stop'],
    ['running', 'pause', 'pause'],
  ] as const)(
    'given a session %s, when one device makes a %s and the other a %s at the same instant, then both sync to one consistent session (AF-01)',
    async (start, one: Change, other: Change) => {
      // Arrange
      const { laptop, phone, clock } = await setUp();
      await laptop.sessions.start({});
      clock.advance(5 * MINUTE);
      if (start === 'paused') {
        await laptop.sessions.pause();
        clock.advance(5 * MINUTE);
      }
      await syncBoth(laptop, phone);
      clock.advance(MINUTE);
      await laptop.sessions[one]();
      await phone.sessions[other]();

      // Act
      await syncBoth(laptop, phone);

      // Assert
      const [onLaptop] = await records(laptop);
      expect(await records(phone)).toEqual(await records(laptop));
      expect(consistent(onLaptop ?? {})).toBe(true);
    },
  );

  it('given the phone’s clock behind the laptop’s, when the phone resumes the session the laptop paused, then its change is stamped after the pause, and wins on both', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(NOW);
    const behind = new FakeClock(new Date(NOW.getTime() - 2 * MINUTE));
    const laptop = await device(vault, clock, 'Laptop');
    const phone = await device(vault, behind, 'Phone');
    await laptop.sessions.start({});
    await syncBoth(laptop, phone);
    clock.advance(5 * MINUTE);
    behind.advance(5 * MINUTE);
    await laptop.sessions.pause();
    await syncBoth(laptop, phone);
    clock.advance(MINUTE);
    behind.advance(MINUTE);

    // Act
    const resumed = await phone.sessions.resume();
    const [item] = await phone.items.ofKind(POMODORO_SESSION_KIND);
    await syncBoth(phone, laptop);

    // Assert
    const stamps = readFieldRecord(item?.body ?? new Uint8Array())?.fields;
    const pausedAt = NOW.getTime() + 5 * MINUTE;
    expect([stamps?.state?.t, stamps?.pausedAt?.t, stamps?.endsAt?.t]).toEqual([
      pausedAt + 1,
      pausedAt + 1,
      pausedAt + 1,
    ]);
    expect(resumed.endsAt).toEqual(new Date(behind.now().getTime() + 20 * MINUTE));
    for (const each of [laptop, phone]) {
      expect(await each.sessions.current()).toMatchObject({ state: 'running', pausedAt: null, endsAt: resumed.endsAt });
    }
  });
});
