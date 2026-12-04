import {
  AddDevice,
  AgentDeviceMustBeCliError,
  AgentKeyStore,
  deviceFingerprint,
  DeviceSessionStore,
  JoinByPairing,
  RemoteUnavailableError,
  TooManyAttemptsError,
  VaultKeyStore,
} from '@mosaic/core';
import { FakeClock, MemoryPairing, MemorySecureStorage, newDeviceKeys, unlockedVault } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceIdentity } from '../platform/device';
import { createPairDeviceStore, type PairDeviceStatus } from './pair-device-store';

const DEVICE: DeviceIdentity = { name: 'Web (Firefox)', platform: 'Web' };

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-04T12:00:00Z'));
  const pairing = new MemoryPairing({ clock });
  const adding = new AddDevice({ host: () => pairing, keys: () => Promise.resolve(vault.store) });
  const storage = new MemorySecureStorage();
  const deviceKeys = await newDeviceKeys();
  const sessions = new DeviceSessionStore(storage);
  const vaultKeys = new VaultKeyStore(storage);
  let onWait: () => Promise<void> = () => Promise.resolve();
  const joining = new JoinByPairing({
    guest: () => pairing,
    deviceKeys: () => Promise.resolve(deviceKeys),
    saveSession: (session) => sessions.save(session),
    remoteFor: () => vault.remote,
    vaultKeys: () => Promise.resolve(vaultKeys),
    agentKeys: () => Promise.resolve(new AgentKeyStore(storage)),
    wait: () => onWait(),
  });
  const onJoined = vi.fn<() => void>();
  const seen: PairDeviceStatus['state'][] = [];
  const waiting: Extract<PairDeviceStatus, { state: 'waiting' }>[] = [];
  const store = createPairDeviceStore({ join: () => joining, device: DEVICE, onJoined });
  store.subscribe((state) => {
    seen.push(state.status.state);
    if (state.status.state === 'waiting') {
      waiting.push(state.status);
    }
  });
  return {
    store,
    pairing,
    adding,
    clock,
    sessions,
    vaultKeys,
    onJoined,
    seen,
    waiting,
    deviceKeys,
    whileWaiting: (work: () => Promise<void>) => {
      onWait = async () => {
        onWait = () => Promise.resolve();
        await work();
      };
    },
  };
}

describe('createPairDeviceStore', () => {
  it('given a code typed and the request approved on the other device, when paired, then the device holds its session and the vault keys and is told it joined (main flow)', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    t.whileWaiting(async () => t.adding.approve(await t.adding.read(opened.pairingId)));

    // Act
    await t.store.getState().pair(` ${opened.code.slice(0, 4).toLowerCase()}-${opened.code.slice(4)} `);

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'joined' });
    expect(t.seen).toEqual(['requesting', 'waiting', 'joined']);
    expect(t.waiting[0]?.fingerprint).toBe(
      await deviceFingerprint(t.deviceKeys.encryptionPublicKey, t.deviceKeys.signingPublicKey),
    );
    expect(t.onJoined).toHaveBeenCalledOnce();
    expect(await t.sessions.load()).not.toBeNull();
    expect(await t.vaultKeys.load()).not.toBeNull();
    const asked = t.pairing.calls.find((call) => call.method === 'requestPairing')?.args[1];
    expect(asked).toMatchObject({ name: 'Web (Firefox)', platform: 'Web', client: 'App' });
  });

  it('given text that is not a code, when paired, then says so without asking the server', async () => {
    // Arrange
    const t = await setUp();

    // Act
    await t.store.getState().pair('not a code');

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'code-invalid' } });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given a code that names no pairing, when paired, then says so (AF-02)', async () => {
    // Arrange
    const t = await setUp();

    // Act
    await t.store.getState().pair('2345-6789');

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'not-found' } });
  });

  it('given the User declines on the other device, when waiting, then says it was declined and keeps nothing (AF-03)', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    t.whileWaiting(() => t.adding.decline(opened.pairingId));

    // Act
    await t.store.getState().pair(opened.code);

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'declined' } });
    expect(await t.sessions.load()).toBeNull();
    expect(t.onJoined).not.toHaveBeenCalled();
  });

  it('given the lifetime ends while waiting, when waiting, then says the pairing expired (AF-01)', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    t.whileWaiting(() => {
      t.clock.advance(600_001);
      return Promise.resolve();
    });

    // Act
    await t.store.getState().pair(opened.code);

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'expired' } });
  });

  it('given another device already asked with the code, when paired, then says the code was used (AF-04)', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const other = await newDeviceKeys();
    await t.pairing.requestPairing(
      { code: opened.code },
      {
        name: 'Other',
        platform: 'Linux',
        client: 'App',
        encryptionPublicKey: other.encryptionPublicKey,
        signingPublicKey: other.signingPublicKey,
      },
    );

    // Act
    await t.store.getState().pair(opened.code);

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'already-requested' } });
  });

  it('given a pairing for an agent device, when the app pairs, then says only the CLI can be one', async () => {
    // Arrange
    const t = await setUp();
    t.pairing.failNext('requestPairing', new AgentDeviceMustBeCliError());

    // Act
    await t.store.getState().pair('2345-6789');

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'agent-only-cli' } });
  });

  it('given too many attempts, when paired, then says how long to wait', async () => {
    // Arrange
    const t = await setUp();
    t.pairing.failNext('requestPairing', new TooManyAttemptsError(30));

    // Act
    await t.store.getState().pair('2345-6789');

    // Assert
    expect(t.store.getState().status).toEqual({
      state: 'entering',
      problem: { kind: 'too-many-attempts', retryAfterSeconds: 30 },
    });
  });

  it('given the server unreachable, when paired, then says pairing needs a connection', async () => {
    // Arrange
    const t = await setUp();
    t.pairing.failNext('requestPairing', new RemoteUnavailableError({ cause: new TypeError('Failed to fetch') }));

    // Act
    await t.store.getState().pair('2345-6789');

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'offline' } });
  });

  it('given a device waiting, when cancelled, then it stops waiting and keeps nothing', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    t.whileWaiting(() => {
      t.store.getState().cancel();
      return Promise.resolve();
    });

    // Act
    await t.store.getState().pair(opened.code);

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: null });
    expect(await t.sessions.load()).toBeNull();
  });

  it('given no server, when paired, then says there is none to pair through', async () => {
    // Arrange
    const store = createPairDeviceStore({ join: null, device: DEVICE });

    // Act
    await store.getState().pair('2345-6789');

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-server' } });
  });
});
