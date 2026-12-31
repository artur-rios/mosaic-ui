import {
  AddDevice,
  AgentDeviceMustBeCliError,
  AgentKeyStore,
  deviceFingerprint,
  DeviceSessionStore,
  JoinByPairing,
  pairingQrText,
  RemoteUnavailableError,
  TooManyAttemptsError,
  VaultKeyStore,
} from '@mosaic/core';
import { FakeClock, MemoryPairing, MemorySecureStorage, newDeviceKeys, unlockedVault } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceIdentity } from '../platform/device';
import { QrScanError, type QrPicture, type QrScanner, type QrScanProblem } from '../platform/qr-scanner';
import { createPairDeviceStore, type PairDeviceStatus } from './pair-device-store';

const DEVICE: DeviceIdentity = { name: 'Web (Firefox)', platform: 'Web' };

/** What the camera shows while it looks: a stream the test never plays. */
const PICTURE: QrPicture = { kind: 'stream', stream: {} as MediaStream };

/** A camera the test lets read, fail, or look on until it is stopped: none is opened. */
function fakeScanner() {
  let settle: { resolve: (text: string | null) => void; reject: (error: unknown) => void } | null = null;
  const stopped = vi.fn<() => void>();
  const scanner = {
    read: vi.fn<QrScanner['read']>(
      ({ signal, onPicture }) =>
        new Promise<string | null>((resolve, reject) => {
          settle = { resolve, reject };
          onPicture(PICTURE);
          signal.addEventListener('abort', () => {
            stopped();
            resolve(null);
          });
        }),
    ),
  };
  return {
    scanner,
    stopped,
    sees: (text: string) => settle?.resolve(text),
    fails: (error: unknown) => settle?.reject(error),
  };
}

async function setUp(scanner: QrScanner | null = null) {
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
  const store = createPairDeviceStore({ join: () => joining, device: DEVICE, onJoined, scanner });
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

  it("given the other device's QR code and the request approved there, when the camera reads it, then the device asks with the pairing's identifier and secret, never the code, shows its security code and joins (step 3)", async () => {
    // Arrange
    const camera = fakeScanner();
    const t = await setUp(camera.scanner);
    const opened = await t.adding.open('Full');
    t.whileWaiting(async () => t.adding.approve(await t.adding.read(opened.pairingId)));
    const scanning = t.store.getState().scan();

    // Act
    camera.sees(pairingQrText(opened.pairingId, opened.secret));
    await scanning;

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'joined' });
    expect(t.seen).toEqual(['scanning', 'scanning', 'requesting', 'waiting', 'joined']);
    const asked = t.pairing.calls.find((call) => call.method === 'requestPairing')?.args;
    expect(asked?.[0]).toEqual({ pairingId: opened.pairingId, secret: opened.secret });
    expect(asked?.[1]).toMatchObject({ name: 'Web (Firefox)', platform: 'Web', client: 'App' });
    // Unchanged by how the pairing was named: the security code both devices show is this device's own.
    expect(t.waiting[0]?.fingerprint).toBe(
      await deviceFingerprint(t.deviceKeys.encryptionPublicKey, t.deviceKeys.signingPublicKey),
    );
    expect(t.onJoined).toHaveBeenCalledOnce();
    expect(await t.sessions.load()).not.toBeNull();
    expect(await t.vaultKeys.load()).not.toBeNull();
  });

  it('given a camera that opened, when it looks, then the screen is given its picture', async () => {
    // Arrange
    const camera = fakeScanner();
    const t = await setUp(camera.scanner);

    // Act
    void t.store.getState().scan();

    // Assert
    expect(t.store.getState().canScan).toBe(true);
    expect(t.store.getState().status).toEqual({ state: 'scanning', picture: PICTURE });
    t.store.getState().cancel();
  });

  it.each([['https://example.com/'], ['mosaic-pair:1:not-a-pairing'], ['7KQM-4WXD']])(
    'given a QR code that is not a pairing code (%s), when the camera reads it, then it is refused without asking the server',
    async (text) => {
      // Arrange
      const camera = fakeScanner();
      const t = await setUp(camera.scanner);
      const scanning = t.store.getState().scan();

      // Act
      camera.sees(text);
      await scanning;

      // Assert
      expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'qr-invalid' } });
      expect(t.pairing.calls).toHaveLength(0);
    },
  );

  it('given a QR code that was refused, when scanned again with the right one, then the device asks to pair', async () => {
    // Arrange
    const camera = fakeScanner();
    const t = await setUp(camera.scanner);
    const opened = await t.adding.open('Full');
    t.whileWaiting(async () => t.adding.approve(await t.adding.read(opened.pairingId)));
    const first = t.store.getState().scan();
    camera.sees('https://example.com/');
    await first;

    // Act
    const second = t.store.getState().scan();
    camera.sees(pairingQrText(opened.pairingId, opened.secret));
    await second;

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'joined' });
  });

  it.each(['denied', 'no-camera', 'unsupported', 'unavailable'] as const satisfies readonly QrScanProblem[])(
    'given the camera cannot be used (%s), when scanned, then says why and goes back to the code (AF-05)',
    async (reason) => {
      // Arrange
      const camera = fakeScanner();
      const t = await setUp(camera.scanner);
      const scanning = t.store.getState().scan();

      // Act
      camera.fails(new QrScanError(reason));
      await scanning;

      // Assert
      expect(t.store.getState().status).toEqual({ state: 'entering', problem: { kind: 'camera', reason } });
      expect(t.pairing.calls).toHaveLength(0);
    },
  );

  it('given a camera that fails without saying why, when scanned, then says the camera could not be used', async () => {
    // Arrange
    const camera = fakeScanner();
    const t = await setUp(camera.scanner);
    const scanning = t.store.getState().scan();

    // Act
    camera.fails(new Error('boom'));
    await scanning;

    // Assert
    expect(t.store.getState().status).toEqual({
      state: 'entering',
      problem: { kind: 'camera', reason: 'unavailable' },
    });
  });

  it('given a platform without a scanner, when scanned, then says a camera cannot be used here (AF-05)', async () => {
    // Arrange
    const t = await setUp();

    // Act
    await t.store.getState().scan();

    // Assert
    expect(t.store.getState().canScan).toBe(false);
    expect(t.store.getState().status).toEqual({
      state: 'entering',
      problem: { kind: 'camera', reason: 'unsupported' },
    });
  });

  it('given the camera looking, when cancelled, then the camera is stopped and the device is back to the code', async () => {
    // Arrange
    const camera = fakeScanner();
    const t = await setUp(camera.scanner);
    const scanning = t.store.getState().scan();

    // Act
    t.store.getState().cancel();
    await scanning;

    // Assert
    expect(camera.stopped).toHaveBeenCalledOnce();
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: null });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given a QR code read just as scanning was cancelled, when it answers, then nothing is asked', async () => {
    // Arrange
    const t = await setUp({
      read: ({ signal }) =>
        new Promise<string | null>((resolve) => {
          signal.addEventListener('abort', () => {
            resolve(pairingQrText('3f2b8c1e-5d47-4a90-b6e1-0c9d8a7f6e5b', 'secret_0123456789-abcdef'));
          });
        }),
    });
    const scanning = t.store.getState().scan();

    // Act
    t.store.getState().cancel();
    await scanning;

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: null });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given a camera that says it failed after it was stopped, when it answers, then nothing is said', async () => {
    // Arrange
    const t = await setUp({
      read: ({ signal }) =>
        new Promise<string | null>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new QrScanError('unavailable'));
          });
        }),
    });
    const scanning = t.store.getState().scan();

    // Act
    t.store.getState().cancel();
    await scanning;

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given a camera that stops looking by itself, when it answers nothing, then the device is back to the code', async () => {
    // Arrange
    const t = await setUp({ read: () => Promise.resolve(null) });

    // Act
    await t.store.getState().scan();

    // Assert
    expect(t.store.getState().status).toEqual({ state: 'entering', problem: null });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given the camera already looking, when scanned or paired again, then nothing more starts', async () => {
    // Arrange
    const camera = fakeScanner();
    const t = await setUp(camera.scanner);
    void t.store.getState().scan();

    // Act
    await t.store.getState().scan();
    await t.store.getState().pair('2345-6789');

    // Assert
    expect(camera.scanner.read).toHaveBeenCalledOnce();
    expect(t.pairing.calls).toHaveLength(0);
    t.store.getState().cancel();
  });

  it('given no server, when scanned, then says there is none to pair through and opens no camera', async () => {
    // Arrange
    const camera = fakeScanner();
    const store = createPairDeviceStore({ join: null, device: DEVICE, scanner: camera.scanner });

    // Act
    await store.getState().scan();

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-server' } });
    expect(camera.scanner.read).not.toHaveBeenCalled();
  });
});
