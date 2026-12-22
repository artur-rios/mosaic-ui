import {
  AddDevice,
  deviceFingerprint,
  PairingExpiredError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultKeyStore,
  type DeviceDescription,
} from '@mosaic/core';
import {
  FakeClock,
  MemoryPairing,
  MemorySecureStorage,
  PROJECT_A_KEY_ID,
  newDeviceKeys,
  unlockedVault,
} from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createAddDeviceStore } from './add-device-store';

async function setUp(options: { projects?: string[]; locked?: boolean; listing?: Promise<string[]> } = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-04T12:00:00Z'));
  const pairing = new MemoryPairing({ clock });
  const keys = options.locked === true ? new VaultKeyStore(new MemorySecureStorage()) : vault.store;
  const adding = new AddDevice({
    host: () => pairing,
    keys: () => Promise.resolve(keys),
    projects: { list: () => options.listing ?? Promise.resolve(options.projects ?? []) },
  });
  const store = createAddDeviceStore({ addDevice: () => adding });
  return { store, pairing, clock };
}

async function newDevice(): Promise<DeviceDescription> {
  const keys = await newDeviceKeys();
  return {
    name: 'New laptop',
    platform: 'Linux',
    client: 'App',
    encryptionPublicKey: keys.encryptionPublicKey,
    signingPublicKey: keys.signingPublicKey,
  };
}

/** The pairing's code as the store shows it, without its hyphen. */
function shownCode(store: Awaited<ReturnType<typeof setUp>>['store']): string {
  const status = store.getState().status;
  return status.state === 'showing' ? status.pairing.code.replace('-', '') : '';
}

describe('createAddDeviceStore', () => {
  it('given an unlocked device, when started, then it offers the kinds with no projects until projects exist (AF-07)', async () => {
    // Arrange
    const { store } = await setUp();

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', projects: [], problem: null });
  });

  it('given projects on this device, when started, then each is offered with its content key', async () => {
    // Arrange
    const { store } = await setUp({ projects: ['project-a'] });

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({
      state: 'choosing',
      projects: [{ projectId: 'project-a', contentKeyId: PROJECT_A_KEY_ID }],
      problem: null,
    });
  });

  it('given the projects still being listed, when a full device is opened meanwhile, then the code stays shown once they are listed', async () => {
    // Arrange
    let listed: (projects: string[]) => void = () => undefined;
    const { store } = await setUp({ listing: new Promise((resolve) => (listed = resolve)) });
    const starting = store.getState().start();

    // Act
    await store.getState().open('Full');
    listed(['project-a']);
    await starting;

    // Assert
    expect(store.getState().status.state).toBe('showing');
  });

  it('given a device without the vault keys, when started, then it says to unlock first', async () => {
    // Arrange
    const { store } = await setUp({ locked: true });

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', problem: { kind: 'locked' } });
  });

  it('given a full device chosen, when opened, then shows the code in two groups, the QR text and the expiry (step 2)', async () => {
    // Arrange
    const { store } = await setUp();
    await store.getState().start();

    // Act
    await store.getState().open('Full');

    // Assert
    const status = store.getState().status;
    expect(status.state).toBe('showing');
    if (status.state === 'showing') {
      expect(status.pairing.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u);
      expect(status.pairing.qrText.startsWith(`mosaic-pair:1:${status.pairing.pairingId}:`)).toBe(true);
      expect(status.pairing.expiresAt).toEqual(new Date('2026-12-04T12:10:00Z'));
      expect(status.pairing.deviceKind).toBe('Full');
    }
  });

  it('given an agent device without projects, when opened, then it stays on the choice and says one is needed (AF-07)', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();

    // Act
    await store.getState().open('Agent', []);

    // Assert
    expect(store.getState().status).toEqual({
      state: 'choosing',
      projects: [],
      problem: { kind: 'projects-required' },
    });
    expect(pairing.calls).toHaveLength(0);
  });

  it('given a device that asked, when refreshed, then shows it to approve with the fingerprint of the keys it sent (step 4)', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    const device = await newDevice();
    await pairing.requestPairing({ code: shownCode(store) }, device);

    // Act
    await store.getState().refresh();

    // Assert
    const status = store.getState().status;
    expect(status.state).toBe('deciding');
    if (status.state === 'deciding') {
      expect(status.requester).toMatchObject({ name: 'New laptop', platform: 'Linux', client: 'App' });
      expect(status.fingerprint).toBe(await deviceFingerprint(device.encryptionPublicKey, device.signingPublicKey));
    }
  });

  it('given the keys changed on the remote after they were shown, when approved, then nothing is sealed and the pairing ends', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    await pairing.requestPairing({ code: shownCode(store) }, await newDevice());
    await store.getState().refresh();
    const shown = store.getState().status;
    const pairingId = shown.state === 'deciding' ? shown.pairing.pairingId : '';
    const swapped = await newDevice();
    const real = pairing.getPairing.bind(pairing);
    pairing.getPairing = async (id) => {
      const state = await real(id);
      return state.requester === null
        ? state
        : { ...state, requester: { ...state.requester, encryptionPublicKey: swapped.encryptionPublicKey } };
    };

    // Act
    await store.getState().approve();

    // Assert
    expect(store.getState().status).toEqual({ state: 'expired' });
    expect(pairing.sealedKeysOf(pairingId)).toBeNull();
  });

  it('given a device that asked, when approved, then the keys are sealed and sent and the pairing is approved (step 5)', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    await pairing.requestPairing({ code: shownCode(store) }, await newDevice());
    await store.getState().refresh();
    const status = store.getState().status;
    const pairingId = status.state === 'deciding' ? status.pairing.pairingId : '';

    // Act
    await store.getState().approve();

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'approved', deviceKind: 'Full' });
    expect(pairing.sealedKeysOf(pairingId)).toHaveLength(1);
  });

  it('given a device that asked, when declined, then the pairing closes and no key is sent (AF-03)', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    await pairing.requestPairing({ code: shownCode(store) }, await newDevice());
    await store.getState().refresh();

    // Act
    await store.getState().decline();

    // Assert
    expect(store.getState().status).toEqual({ state: 'declined' });
    expect(pairing.calls.some((call) => call.method === 'approvePairing')).toBe(false);
  });

  it('given the lifetime over, when refreshed, then says the pairing expired (AF-01)', async () => {
    // Arrange
    const { store, clock } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    clock.advance(600_001);

    // Act
    await store.getState().refresh();

    // Assert
    expect(store.getState().status).toEqual({ state: 'expired' });
  });

  it('given the server unreachable for a moment, when refreshed, then it keeps showing the code', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    const before = store.getState().status;
    pairing.failNext('getPairing', new RemoteUnavailableError({ cause: new TypeError('Failed to fetch') }));

    // Act
    await store.getState().refresh();

    // Assert
    expect(store.getState().status).toBe(before);
  });

  it('given the pairing expired while deciding, when approved, then says it expired', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    await store.getState().open('Full');
    await pairing.requestPairing({ code: shownCode(store) }, await newDevice());
    await store.getState().refresh();
    pairing.failNext('getPairing', new PairingExpiredError());

    // Act
    await store.getState().approve();

    // Assert
    expect(store.getState().status).toEqual({ state: 'expired' });
  });

  it('given the session ended, when opened, then says to sign in', async () => {
    // Arrange
    const { store, pairing } = await setUp();
    await store.getState().start();
    pairing.failNext('openPairing', new SessionEndedError());

    // Act
    await store.getState().open('Full');

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', problem: { kind: 'not-signed-in' } });
  });

  it('given no server, when started, then says there is none to pair through', async () => {
    // Arrange
    const store = createAddDeviceStore({ addDevice: null });

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', problem: { kind: 'no-server' } });
  });
});
