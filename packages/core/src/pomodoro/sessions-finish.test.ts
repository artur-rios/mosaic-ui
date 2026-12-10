import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { FakeClock } from '../testing/fake-clock';
import { readFieldRecord } from '../sync/field-merge';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import type { PomodoroSettings } from './pomodoro-settings';
import { POMODORO_SESSION_KIND, readSessionRecord } from './session-records';
import { PomodoroSessions, RecordStorePomodoroNotices, SessionRunningError } from './sessions';

// UC-47 (FR-PO-04, FR-PO-08, FR-PO-11): a session reaches its end. The first device to see it marks it completed (step 2),
// and a device opened later marks one whose end passed while none was running (AF-01); two devices marking it at once
// write the same values. A completed focus session tied to a work item counts toward it, the count derived from the
// completed sessions, never stored (step 3, AF-03). Then a break is offered: short, or long once the focus sessions
// completed since the last long break on the same local day reach the settings' number (the owner's decision of
// 2026-12-10: stopped sessions never count, a skipped break does not reset the count, a new day starts it again); after
// a break, the next focus session (step 4, AF-02). The offer is this device's, never synced; the User starts it or skips
// it.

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

const TASKS = new Map([
  ['task-1', { id: 'task-1', title: 'Write the report', estimate: 2 }],
  ['task-2', { id: 'task-2', title: 'Read the mail', estimate: null }],
]);

const SETTINGS: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
};

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  name: string,
  settings: Partial<PomodoroSettings> = {},
): Promise<Device> {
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
  const sessions = new PomodoroSessions({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    settings: () => ({ read: () => Promise.resolve({ ...SETTINGS, ...settings }) }),
    workItems: () => ({ task: (taskId: string) => Promise.resolve(TASKS.get(taskId) ?? null) }),
    deviceId: () => Promise.resolve(id),
    deviceName: (deviceId) => engine.deviceName(deviceId),
    notices: () => Promise.resolve(new RecordStorePomodoroNotices(store)),
    clock,
    timeZone: 'UTC',
  });
  return { id, sessions, engine, items };
}

async function setUp(settings: Partial<PomodoroSettings> = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(NOW);
  const laptop = await device(vault, clock, 'Laptop', settings);
  const phone = await device(vault, clock, 'Phone', settings);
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

async function records(on: Device) {
  return (await on.items.ofKind(POMODORO_SESSION_KIND)).map((item) => ({
    id: item.itemId,
    ...readSessionRecord(item.body),
  }));
}

/** A focus session run to its end and completed on `on`, `task` its work item when given; the clock left at its end. */
async function focusDone(on: Device, clock: FakeClock, task: string | null = null): Promise<string> {
  const { session } = await on.sessions.start({ workItemId: task });
  clock.set(session.endsAt);
  await on.sessions.complete();
  return session.id;
}

/** A break of `kind` run to its end and completed on `on`. */
async function breakDone(on: Device, clock: FakeClock, kind: 'short-break' | 'long-break'): Promise<string> {
  const { session } = await on.sessions.start({ kind });
  clock.set(session.endsAt);
  await on.sessions.complete();
  return session.id;
}

describe('PomodoroSessions.complete (UC-47 step 2)', () => {
  it('given a session running whose end has come, when the device sees it, then it is marked completed, saved to sync, and none is on', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({ workItemId: 'task-1' });
    clock.set(session.endsAt);

    // Act
    const completed = await laptop.sessions.complete();

    // Assert
    expect(completed).toEqual([{ ...session, state: 'completed' }]);
    expect(await records(laptop)).toEqual([expect.objectContaining({ id: session.id, state: 'completed' })]);
    const [item] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    expect(item?.pending).toBe(true);
    expect(await laptop.sessions.current()).toBeNull();
  });

  it('given a session running before its end, when the device looks, then nothing is completed', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.set(new Date(session.endsAt.getTime() - 1));

    // Act
    const completed = await laptop.sessions.complete();

    // Assert
    expect(completed).toEqual([]);
    expect(await laptop.sessions.current()).toEqual(session);
  });

  it('given a session paused before its end, when the old end has passed, then it is not completed: it keeps its time left', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await laptop.sessions.start({});
    clock.advance(10 * MINUTE);
    const paused = await laptop.sessions.pause();
    clock.advance(60 * MINUTE);

    // Act
    const completed = await laptop.sessions.complete();

    // Assert
    expect(completed).toEqual([]);
    expect(await laptop.sessions.current()).toEqual(paused);
  });

  it('given a session stopped, when its end has passed, then it is never completed', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    await laptop.sessions.stop();
    clock.set(session.endsAt);

    // Act
    const completed = await laptop.sessions.complete();

    // Assert
    expect(completed).toEqual([]);
    expect(await records(laptop)).toEqual([expect.objectContaining({ state: 'stopped' })]);
  });

  it('given a session resumed after a pause, when its old end comes, then it is not completed; at its new end, it is', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.advance(10 * MINUTE);
    await laptop.sessions.pause();
    clock.advance(5 * MINUTE);
    const resumed = await laptop.sessions.resume();
    clock.set(session.endsAt);

    // Act
    const atOldEnd = await laptop.sessions.complete();
    clock.set(resumed.endsAt);
    const atNewEnd = await laptop.sessions.complete();

    // Assert
    expect(atOldEnd).toEqual([]);
    expect(atNewEnd.map(({ id, state }) => ({ id, state }))).toEqual([{ id: session.id, state: 'completed' }]);
  });

  it('given a session completed, when the device looks again, then nothing more is written', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await focusDone(laptop, clock);
    const [before] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    clock.advance(MINUTE);

    // Act
    const completed = await laptop.sessions.complete();

    // Assert
    expect(completed).toEqual([]);
    const [after] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    expect(after?.body).toEqual(before?.body);
  });

  it('given an agent device, when it looks for sessions to complete, then it completes none and is not refused: it holds no Pomodoro', async () => {
    // Arrange
    const { laptop } = await setUp();
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      deviceId: () => Promise.resolve(laptop.id),
    });

    // Act
    const completed = await sessions.complete();

    // Assert
    expect(completed).toEqual([]);
  });
});

describe('PomodoroSessions.complete across devices (UC-47 steps 1 and 2, AF-01)', () => {
  it('given the laptop running when the end came, when it completes the session and syncs, then the phone shows it completed', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    await syncBoth(laptop, phone);
    clock.set(session.endsAt);
    await laptop.sessions.complete();

    // Act
    await syncBoth(laptop, phone);

    // Assert
    expect((await records(phone))[0]).toMatchObject({ id: session.id, state: 'completed' });
    expect(await phone.sessions.complete()).toEqual([]);
    expect(await phone.sessions.current()).toBeNull();
  });

  it('given no device running when the end passed, when the phone opens hours later, then it marks the session completed, and the laptop shows it once synced (AF-01)', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session } = await laptop.sessions.start({ workItemId: 'task-1' });
    await syncBoth(laptop, phone);
    clock.set(new Date(session.endsAt.getTime() + 3 * 60 * MINUTE));

    // Act
    const completed = await phone.sessions.complete();
    await syncBoth(phone, laptop);

    // Assert
    expect(completed.map(({ id, state }) => ({ id, state }))).toEqual([{ id: session.id, state: 'completed' }]);
    expect((await records(laptop))[0]).toMatchObject({ state: 'completed', endsAt: session.endsAt.getTime() });
    expect(await laptop.sessions.complete()).toEqual([]);
    expect((await laptop.sessions.focusCounts()).get('task-1')).toBe(1);
  });

  it('given both devices see the end at once, when both mark the session completed and sync, then both hold the same record and it counts once', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session } = await laptop.sessions.start({ workItemId: 'task-1' });
    await syncBoth(laptop, phone);
    clock.set(session.endsAt);
    await laptop.sessions.complete();
    clock.advance(1_000);
    await phone.sessions.complete();

    // Act
    await syncBoth(laptop, phone);

    // Assert
    const [onLaptop] = await records(laptop);
    const [onPhone] = await records(phone);
    expect(onLaptop).toEqual(onPhone);
    expect(onLaptop).toMatchObject({ state: 'completed', pausedAt: null });
    expect(await laptop.sessions.focusCounts()).toEqual(new Map([['task-1', 1]]));
    expect(await phone.sessions.focusCounts()).toEqual(new Map([['task-1', 1]]));
  });

  it('given a session a later start on another device stopped, when its end has passed before the settlement, then it is not completed: the settlement stops it', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const { session: earlier } = await laptop.sessions.start({ workItemId: 'task-1' });
    clock.advance(2 * MINUTE);
    const { session: later } = await phone.sessions.start({ workItemId: 'task-1' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.set(later.endsAt);

    // Act
    const completed = await phone.sessions.complete();
    await phone.sessions.settle();
    await syncBoth(phone, laptop);

    // Assert
    expect(completed.map(({ id }) => id)).toEqual([later.id]);
    const kept = await records(laptop);
    expect(kept.find(({ id }) => id === earlier.id)).toMatchObject({ state: 'stopped', supersededBy: later.id });
    expect(kept.find(({ id }) => id === later.id)).toMatchObject({ state: 'completed' });
    expect(await laptop.sessions.focusCounts()).toEqual(new Map([['task-1', 1]]));
  });

  it('given two sessions run one after the other on two devices offline, when they sync, then both are completed: they never overlapped', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const first = await focusDone(laptop, clock, 'task-1');
    clock.advance(MINUTE);
    const second = await focusDone(phone, clock, 'task-1');

    // Act
    await syncBoth(laptop, phone);
    await laptop.sessions.settle();

    // Assert
    const kept = await records(laptop);
    expect(kept.map(({ id, state }) => ({ id, state }))).toEqual([
      { id: first, state: 'completed' },
      { id: second, state: 'completed' },
    ]);
    expect((await laptop.sessions.focusCounts()).get('task-1')).toBe(2);
  });

  it('given the end came, when the session is completed, then its state is changed alone with the pause time, as a change of the session is', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.set(new Date(session.endsAt.getTime() + 5 * MINUTE));

    // Act
    await laptop.sessions.complete();

    // Assert
    const [item] = await laptop.items.ofKind(POMODORO_SESSION_KIND);
    const fields = readFieldRecord(item?.body ?? new Uint8Array())?.fields ?? {};
    const changedAt = clock.now().getTime();
    expect(fields.state).toEqual({ v: 'completed', t: changedAt });
    expect(fields.pausedAt).toEqual({ v: null, t: changedAt });
    expect(fields.endsAt).toEqual({ v: session.endsAt.getTime(), t: NOW.getTime() });
  });
});

describe('PomodoroSessions.focusCounts (UC-47 step 3, AF-03, FR-PO-11)', () => {
  it('given focus sessions completed, stopped, on their own and breaks, when counted, then only the completed focus sessions tied to a work item count, each toward its own', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await focusDone(laptop, clock, 'task-1');
    await breakDone(laptop, clock, 'short-break');
    await focusDone(laptop, clock, 'task-2');
    await focusDone(laptop, clock);
    await laptop.sessions.start({ workItemId: 'task-1' });
    await laptop.sessions.stop();
    await focusDone(laptop, clock, 'task-1');

    // Act
    const counts = await laptop.sessions.focusCounts();

    // Assert
    expect(counts).toEqual(
      new Map([
        ['task-1', 2],
        ['task-2', 1],
      ]),
    );
  });

  it('given more focus sessions completed than the estimate, when counted, then the count goes past it (AF-03)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 3; each += 1) {
      await focusDone(laptop, clock, 'task-1');
    }

    // Act
    const counts = await laptop.sessions.focusCounts();

    // Assert
    expect(counts.get('task-1')).toBe(3);
    expect(TASKS.get('task-1')?.estimate).toBe(2);
  });

  it('given an agent device, when the counts are read, then it is refused: Pomodoro is a full device’s (§7)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      deviceId: () => Promise.resolve(laptop.id),
    });

    // Act
    const refused = await sessions.focusCounts().catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
  });
});

describe('PomodoroSessions.start of a break (UC-47 step 4, FR-PO-05, FR-PO-08)', () => {
  it.each([
    ['short-break', 5],
    ['long-break', 15],
  ] as const)(
    'given no session on, when a %s starts, then it runs for its length in the settings, for no work item',
    async (kind, minutes) => {
      // Arrange
      const { laptop } = await setUp();

      // Act
      const { session } = await laptop.sessions.start({ kind });

      // Assert
      expect(session).toMatchObject({
        kind,
        workItem: null,
        state: 'running',
        startedAt: NOW,
        endsAt: new Date(NOW.getTime() + minutes * MINUTE),
      });
      expect((await records(laptop))[0]).toMatchObject({ kind, workItemId: null });
    },
  );

  it('given break lengths other than the defaults in the settings, when breaks start, then they last that long', async () => {
    // Arrange
    const { laptop, clock } = await setUp({ shortBreakMinutes: 7, longBreakMinutes: 30 });

    // Act
    const { session: short } = await laptop.sessions.start({ kind: 'short-break' });
    clock.set(short.endsAt);
    const { session: long } = await laptop.sessions.start({ kind: 'long-break' });

    // Assert
    expect(short.endsAt.getTime() - short.startedAt.getTime()).toBe(7 * MINUTE);
    expect(long.endsAt.getTime() - long.startedAt.getTime()).toBe(30 * MINUTE);
  });

  it('given a session on, when a break is started, then it asks first, as any start does (FR-PO-05)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const { session: on } = await laptop.sessions.start({});

    // Act
    const refused = await laptop.sessions.start({ kind: 'short-break' }).catch((error: unknown) => error);
    const { session, stopped } = await laptop.sessions.start({ kind: 'short-break', stopCurrent: true });

    // Assert
    expect(refused).toBeInstanceOf(SessionRunningError);
    expect(stopped.map(({ id, state }) => ({ id, state }))).toEqual([{ id: on.id, state: 'stopped' }]);
    expect(session.kind).toBe('short-break');
  });

  it('given a work item, when a break is started for it, then the break is for none: a break counts toward nothing', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const { session } = await laptop.sessions.start({ kind: 'short-break', workItemId: 'task-1' });

    // Assert
    expect(session.workItem).toBeNull();
  });
});

describe('PomodoroSessions.offer (UC-47 step 4, AF-02, FR-PO-08)', () => {
  it('given a focus session on its own completed, when the offer is read, then a short break is offered, with its length and no count', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const id = await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer).toMatchObject({ after: { id, kind: 'focus', state: 'completed' }, next: 'short-break', minutes: 5 });
    expect(offer?.count).toBeNull();
    expect(offer?.focusSessions).toBe(1);
  });

  it('given a focus session for a work item completed, when the offer is read, then it says the work item’s count against its estimate (step 3)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await focusDone(laptop, clock, 'task-1');

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer?.count).toEqual({ done: 1, estimate: 2 });
  });

  it('given a work item past its estimate, when the offer is read, then the count shows above it (AF-03)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 3; each += 1) {
      await focusDone(laptop, clock, 'task-1');
    }

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer?.count).toEqual({ done: 3, estimate: 2 });
  });

  it('given a work item with no estimate, when the offer is read, then its count shows with none', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await focusDone(laptop, clock, 'task-2');

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer?.count).toEqual({ done: 1, estimate: null });
  });

  it('given a work item this device does not hold, when the offer is read, then its count shows with no estimate', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await focusDone(laptop, clock, 'task-1');
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve() },
      workItems: () => ({ task: () => Promise.resolve(null) }),
      deviceId: () => Promise.resolve(laptop.id),
      clock,
    });

    // Act
    const offer = await sessions.offer();

    // Assert
    expect(offer?.count).toEqual({ done: 1, estimate: null });
    expect(offer?.after.workItem).toEqual({ id: 'task-1', title: null });
  });

  it('given the fourth focus session of the day completed, when the offer is read, then a long break is offered (the owner’s decision of 2026-12-10)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 3; each += 1) {
      await focusDone(laptop, clock);
      expect((await laptop.sessions.offer())?.next).toBe('short-break');
      await breakDone(laptop, clock, 'short-break');
    }
    await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer).toMatchObject({ next: 'long-break', minutes: 15, focusSessions: 4 });
  });

  it('given another number of sessions before a long break in the settings, when that many are completed, then the long break comes then', async () => {
    // Arrange
    const { laptop, clock } = await setUp({ sessionsBeforeLongBreak: 2 });
    await focusDone(laptop, clock);
    expect((await laptop.sessions.offer())?.next).toBe('short-break');

    // Act
    await focusDone(laptop, clock);
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer?.next).toBe('long-break');
  });

  it('given focus sessions stopped among those completed, when the offer is read, then the stopped ones never count', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 3; each += 1) {
      await focusDone(laptop, clock);
      await laptop.sessions.start({});
      clock.advance(MINUTE);
      await laptop.sessions.stop();
    }
    await focusDone(laptop, clock);
    const fourth = await laptop.sessions.offer();
    await laptop.sessions.start({});
    clock.advance(MINUTE);
    await laptop.sessions.stop();
    await focusDone(laptop, clock);

    // Act
    const fifth = await laptop.sessions.offer();

    // Assert
    expect(fourth).toMatchObject({ next: 'long-break', focusSessions: 4 });
    expect(fifth).toMatchObject({ next: 'long-break', focusSessions: 5 });
  });

  it('given a long break skipped, when the next focus session is completed, then a long break is offered again: skipping does not reset the count', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 4; each += 1) {
      await focusDone(laptop, clock);
    }
    const skipped = await laptop.sessions.offer();
    await laptop.sessions.skipOffer(skipped?.after.id ?? '');
    await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(skipped?.next).toBe('long-break');
    expect(offer).toMatchObject({ next: 'long-break', focusSessions: 5 });
  });

  it('given a long break completed, when the next focus session is completed, then the count starts again: a short break is offered', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 4; each += 1) {
      await focusDone(laptop, clock);
    }
    await breakDone(laptop, clock, 'long-break');
    await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer).toMatchObject({ next: 'short-break', focusSessions: 1 });
  });

  it('given a long break stopped, when the next focus session is completed, then the count goes on: a stopped session never counts', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    for (let each = 0; each < 4; each += 1) {
      await focusDone(laptop, clock);
    }
    await laptop.sessions.start({ kind: 'long-break' });
    clock.advance(MINUTE);
    await laptop.sessions.stop();
    await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer).toMatchObject({ next: 'long-break', focusSessions: 5 });
  });

  it('given three focus sessions completed yesterday, when the first of today is completed, then a short break is offered: a new day starts the count', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    clock.set(new Date('2026-12-09T22:00:00.000Z'));
    for (let each = 0; each < 3; each += 1) {
      await focusDone(laptop, clock);
    }
    clock.set(new Date('2026-12-10T08:00:00.000Z'));
    await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(offer).toMatchObject({ next: 'short-break', focusSessions: 1 });
  });

  it('given a focus session that ends just after midnight, when the offer is read, then it counts on the day it ended', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    clock.set(new Date('2026-12-09T22:00:00.000Z'));
    for (let each = 0; each < 3; each += 1) {
      await focusDone(laptop, clock);
    }
    clock.set(new Date('2026-12-09T23:50:00.000Z'));
    await focusDone(laptop, clock);

    // Act
    const offer = await laptop.sessions.offer();

    // Assert
    expect(clock.now()).toEqual(new Date('2026-12-10T00:15:00.000Z'));
    expect(offer).toMatchObject({ next: 'short-break', focusSessions: 1 });
  });

  it('given focus sessions completed on two devices, when they sync, then the offer counts them all, on both devices alike', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    await focusDone(laptop, clock);
    await focusDone(phone, clock);
    await focusDone(laptop, clock);
    await syncBoth(laptop, phone);
    await focusDone(phone, clock);
    await syncBoth(laptop, phone);

    // Act
    const onLaptop = await laptop.sessions.offer();
    const onPhone = await phone.sessions.offer();

    // Assert
    expect(onLaptop).toMatchObject({ next: 'long-break', focusSessions: 4 });
    expect(onPhone).toMatchObject({ next: 'long-break', focusSessions: 4 });
  });

  it.each(['short-break', 'long-break'] as const)(
    'given a %s completed, when the offer is read, then the next focus session is offered (AF-02)',
    async (kind) => {
      // Arrange
      const { laptop, clock } = await setUp();
      await focusDone(laptop, clock, 'task-1');
      const id = await breakDone(laptop, clock, kind);

      // Act
      const offer = await laptop.sessions.offer();

      // Assert
      expect(offer).toMatchObject({ after: { id, kind }, next: 'focus', minutes: 25, count: null });
    },
  );

  it('given the offer skipped on the laptop, when each device reads it, then the laptop offers nothing and the phone still offers it: an offer is the device’s own', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const id = await focusDone(laptop, clock);
    await syncBoth(laptop, phone);

    // Act
    await laptop.sessions.skipOffer(id);

    // Assert
    expect(await laptop.sessions.offer()).toBeNull();
    expect((await phone.sessions.offer())?.next).toBe('short-break');
  });

  it('given a break offered, when it is started, then nothing is offered while it is on; once completed, the focus session is', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    await focusDone(laptop, clock);
    const offered = await laptop.sessions.offer();

    // Act
    const { session } = await laptop.sessions.start({ kind: offered?.next ?? 'focus' });
    const whileOn = await laptop.sessions.offer();
    clock.set(session.endsAt);
    await laptop.sessions.complete();
    const after = await laptop.sessions.offer();

    // Assert
    expect(whileOn).toBeNull();
    expect(after).toMatchObject({ after: { id: session.id }, next: 'focus' });
  });

  it('given the last session stopped, or none yet, when the offer is read, then nothing is offered', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    await focusDone(laptop, clock);
    await laptop.sessions.start({});
    await laptop.sessions.stop();

    // Act
    const afterStop = await laptop.sessions.offer();
    const none = await phone.sessions.offer();

    // Assert
    expect(afterStop).toBeNull();
    expect(none).toBeNull();
  });

  it('given a session whose end has passed but not yet completed, when the offer is read, then nothing is offered until it is', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const { session } = await laptop.sessions.start({});
    clock.set(session.endsAt);

    // Act
    const before = await laptop.sessions.offer();
    await laptop.sessions.complete();
    const after = await laptop.sessions.offer();

    // Assert
    expect(before).toBeNull();
    expect(after?.next).toBe('short-break');
  });

  it('given an agent device, when the offer is read or skipped, then it is refused: Pomodoro is a full device’s (§7)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      deviceId: () => Promise.resolve(laptop.id),
    });

    // Act
    const read = await sessions.offer().catch((error: unknown) => error);
    const skipped = await sessions.skipOffer('s').catch((error: unknown) => error);

    // Assert
    expect(read).toBeInstanceOf(AgentDeviceRefusedError);
    expect(skipped).toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given the offer skipped, when the device signs out, then what it skipped is forgotten with its notices', async () => {
    // Arrange
    const { store, close } = await createMemoryRecordStore();
    closers.push(close);
    const notices = new RecordStorePomodoroNotices(store);
    await notices.skip('s1');
    await notices.see('s0');

    // Act
    const before = await notices.skipped();
    await notices.clear();

    // Assert
    expect(before).toBe('s1');
    expect(await notices.skipped()).toBeNull();
    expect(await notices.seen()).toBeNull();
  });
});

describe('PomodoroSessions.latest (UC-47 step 1: what rings)', () => {
  it('given sessions started, completed and stopped, when the latest is read, then it is the one of the latest start, whatever its state', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    expect(await laptop.sessions.latest()).toBeNull();
    const done = await focusDone(laptop, clock);
    const completed = await laptop.sessions.latest();
    const { session } = await laptop.sessions.start({});
    await laptop.sessions.stop();

    // Act
    const latest = await laptop.sessions.latest();

    // Assert
    expect(completed).toMatchObject({ id: done, state: 'completed' });
    expect(latest).toMatchObject({ id: session.id, state: 'stopped' });
  });
});
