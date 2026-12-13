import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../../accounts/errors';
import { loadOrCreateDeviceKeys } from '../../crypto/device-keys';
import { LocalDeviceStore } from '../../keeping/device-vault';
import { AddDevice, agentReachWarning } from '../../pairing/add-device';
import {
  AgentDeviceMustBeCliError,
  PairingAlreadyRequestedError,
  PairingDeclinedError,
  PairingExpiredError,
  PairingFinishedError,
  PairingNotFoundError,
} from '../../pairing/errors';
import { JoinByPairing, type JoiningDevice } from '../../pairing/join-by-pairing';
import { FakeClock } from '../../testing/fake-clock';
import { MemorySecureStorage } from '../../testing/memory-secure-storage';
import { MemoryVaultStore } from '../../testing/memory-vault-store';
import { sampleEnvelopes } from '../../testing/sample-vault';
import { PROJECT_A_KEY_ID, unlockedVault } from '../../testing/unlocked-vault';
import { AgentKeyStore } from '../../vault/agent-keys';
import { VaultKeyStore } from '../../vault/vault-keys';
import { FolderPairing } from './folder-pairing';
import { FolderRemote } from './folder-remote';
import { folderSelf } from './folder-self';

// Pairing through a folder remote (UC-56 step 5, UC-11, FR-DV-08): files in the folder, both directions between the
// desktop app and the CLI, a full device and an agent device, and the refusals of a pairing over.

const APP: JoiningDevice = { name: 'Desktop', platform: 'Linux', client: 'App' };
const CLI: JoiningDevice = { name: 'Terminal', platform: 'Linux', client: 'Cli' };

/** A program on the computer: its secure storage, its folder remote and its pairing, as the app or the CLI composes them. */
function program(files: MemoryVaultStore, clock: FakeClock, describe: JoiningDevice) {
  const storage = new MemorySecureStorage();
  const remote = new FolderRemote(files, {
    clock,
    program: describe.client === 'Cli' ? 'the Mosaic CLI' : 'the Mosaic app',
    self: folderSelf(
      () => Promise.resolve(storage),
      () => describe,
    ),
  });
  const pairing = new FolderPairing(files, remote, { clock });
  const joining = new JoinByPairing({
    guest: () => pairing,
    deviceKeys: () => loadOrCreateDeviceKeys(storage),
    saveSession: () => Promise.reject(new Error('a folder gives no session')),
    saveDeviceId: (id) => new LocalDeviceStore(storage).keep(id),
    remoteFor: () => remote,
    vaultKeys: () => Promise.resolve(new VaultKeyStore(storage)),
    agentKeys: () => Promise.resolve(new AgentKeyStore(storage)),
    wait: () => Promise.resolve(),
  });
  const adding = new AddDevice({ host: () => pairing, keys: () => Promise.resolve(new VaultKeyStore(storage)) });
  return { storage, remote, pairing, joining, adding };
}

/** A vault in a folder, unlocked in `first` (the device that made it), and a second program not joined yet. */
async function setUp(first: JoiningDevice, second: JoiningDevice) {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-13T10:00:00Z'));
  const files = new MemoryVaultStore();
  const host = program(files, clock, first);
  await new VaultKeyStore(host.storage).save(vault.keys);
  await new LocalDeviceStore(host.storage).keep('made-the-vault');
  await host.remote.createVault({ envelopes: sampleEnvelopes(), contentKeys: await vault.remote.listContentKeys() });
  const guest = program(files, clock, second);
  return { vault, clock, files, host, guest };
}

describe('FolderPairing (UC-56 step 5)', () => {
  it.each([
    ['the app adds the CLI', APP, CLI],
    ['the CLI adds the app', CLI, APP],
  ])(
    'given %s as a full device, when approved and claimed, then it holds the vault key, is listed and syncs',
    async (_, first, second) => {
      // Arrange
      const { vault, files, host, guest } = await setUp(first, second);
      const opened = await host.adding.open('Full');

      // Act
      const pending = await guest.joining.request({ code: opened.code }, second);
      const state = await host.adding.read(opened.pairingId);
      await host.adding.approve(state);
      const joined = await guest.joining.complete(pending);

      // Assert
      expect(state.requester).toMatchObject({ name: second.name, client: second.client });
      expect(joined.accountId).toBeNull();
      expect(joined.deviceKind).toBe('Full');
      expect(await new LocalDeviceStore(guest.storage).load()).toBe(joined.deviceId);
      expect((await new VaultKeyStore(guest.storage).load())?.vaultKey).toEqual(vault.keys.vaultKey);
      expect((await host.remote.listDevices()).devices.map((device) => [device.id, device.client])).toEqual([
        ['made-the-vault', first.client],
        [joined.deviceId, second.client],
      ]);
      expect(await guest.remote.listChanges(null)).toMatchObject({ complete: true });
      expect((await host.adding.read(opened.pairingId)).status).toBe('Claimed');
      expect((await files.list(`pairing/${opened.pairingId}`)).map((entry) => entry.path).sort()).toEqual([
        `pairing/${opened.pairingId}/claimed`,
        `pairing/${opened.pairingId}/offer`,
        `pairing/${opened.pairingId}/request`,
      ]);
    },
  );

  it('given a pairing for an agent device, when the CLI joins, then it holds only its project keys, is listed as an agent, and the warning is shown', async () => {
    // Arrange
    const { host, guest } = await setUp(APP, CLI);
    const opened = await host.adding.open('Agent', [PROJECT_A_KEY_ID]);

    // Act
    const pending = await guest.joining.request({ code: opened.code }, CLI);
    await host.adding.approve(await host.adding.read(opened.pairingId));
    const joined = await guest.joining.complete(pending);

    // Assert
    expect(agentReachWarning(host.pairing.remoteKind)).toContain('every file');
    expect(joined).toMatchObject({ deviceKind: 'Agent', contentKeyIds: [PROJECT_A_KEY_ID] });
    expect([...((await new AgentKeyStore(guest.storage).load())?.contentKeys.keys() ?? [])]).toEqual([
      PROJECT_A_KEY_ID,
    ]);
    expect(await new VaultKeyStore(guest.storage).load()).toBeNull();
    const agent = (await host.remote.listDevices()).devices.find((device) => device.id === joined.deviceId);
    expect(agent).toMatchObject({ kind: 'Agent', projects: [PROJECT_A_KEY_ID] });
  });

  it('given the offer in the folder, when read, then it holds neither the code nor the secret', async () => {
    // Arrange
    const { files, host } = await setUp(APP, CLI);

    // Act
    const opened = await host.adding.open('Full');

    // Assert
    const offer = new TextDecoder().decode(await files.read(`pairing/${opened.pairingId}/offer`));
    expect(offer).not.toContain(opened.code);
    expect(offer).not.toContain(opened.secret);
  });

  it('given the QR code, when the app joins with it, then the pairing is found', async () => {
    // Arrange
    const { host, guest } = await setUp(CLI, APP);
    const opened = await host.adding.open('Full');

    // Act
    const pending = await guest.joining.request({ pairingId: opened.pairingId, secret: opened.secret }, APP);

    // Assert
    expect(pending.pairingId).toBe(opened.pairingId);
  });

  it('given a declined pairing, when the guest claims, then it is told so (AF-03)', async () => {
    // Arrange
    const { host, guest } = await setUp(APP, CLI);
    const opened = await host.adding.open('Full');
    const pending = await guest.joining.request({ code: opened.code }, CLI);

    // Act
    await host.adding.decline(opened.pairingId);

    // Assert
    await expect(guest.joining.complete(pending)).rejects.toThrow(PairingDeclinedError);
    await expect(host.adding.decline(opened.pairingId)).rejects.toThrow(PairingFinishedError);
  });

  it('given a pairing over 10 minutes old, when asked for or claimed, then it has expired (AF-01), and the next pairing removes it', async () => {
    // Arrange
    const { clock, files, host, guest } = await setUp(APP, CLI);
    const first = await host.adding.open('Full');
    const second = await host.adding.open('Full');
    const pending = await guest.joining.request({ code: second.code }, CLI);
    clock.advance(600_000);

    // Act
    const [asking, claiming] = await Promise.allSettled([
      guest.joining.request({ code: first.code }, CLI),
      guest.joining.complete(pending),
    ]);

    // Assert
    expect(asking.status === 'rejected' && (asking.reason as unknown)).toBeInstanceOf(PairingExpiredError);
    expect(claiming.status === 'rejected' && (claiming.reason as unknown)).toBeInstanceOf(PairingExpiredError);
    await host.adding.open('Full');
    expect(await files.list(`pairing/${first.pairingId}`)).toEqual([]);
    expect(await files.list(`pairing/${second.pairingId}`)).toEqual([]);
  });

  it('given a wrong code, when asked, then no pairing is found; a second request is refused', async () => {
    // Arrange
    const { host, guest } = await setUp(APP, CLI);
    const opened = await host.adding.open('Full');
    await guest.joining.request({ code: opened.code }, CLI);

    // Act
    const [wrong, again] = await Promise.allSettled([
      guest.joining.request({ code: 'ZZZZ-ZZZZ' }, CLI),
      guest.joining.request({ code: opened.code }, CLI),
    ]);

    // Assert
    expect(wrong.status === 'rejected' && (wrong.reason as unknown)).toBeInstanceOf(PairingNotFoundError);
    expect(again.status === 'rejected' && (again.reason as unknown)).toBeInstanceOf(PairingAlreadyRequestedError);
  });

  it('given an agent pairing, when the app asks, then only the CLI can join as an agent device', async () => {
    // Arrange
    const { host, guest } = await setUp(CLI, APP);
    const opened = await host.adding.open('Agent', [PROJECT_A_KEY_ID]);

    // Act
    const act = guest.joining.request({ code: opened.code }, APP);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceMustBeCliError);
  });

  it('given a request changed after the User saw it, when approved, then no key is sealed to it', async () => {
    // Arrange
    const { files, host, guest } = await setUp(APP, CLI);
    const opened = await host.adding.open('Full');
    await guest.joining.request({ code: opened.code }, CLI);
    const seen = await host.adding.read(opened.pairingId);
    const path = `pairing/${opened.pairingId}/request`;
    const changed = new TextDecoder().decode(await files.read(path)).replace('Terminal', 'Intruder');
    await files.write(path, new TextEncoder().encode(changed));

    // Act
    const act = host.adding.approve(seen);

    // Assert
    await expect(act).rejects.toThrow(PairingFinishedError);
    expect(await files.stat(`pairing/${opened.pairingId}/answer`)).toBeNull();
    expect((await host.remote.listDevices()).devices).toHaveLength(1);
  });

  it('given an agent device, when it opens a pairing, then it is refused', async () => {
    // Arrange
    const { files, clock } = await setUp(APP, CLI);
    const agent = program(files, clock, CLI);
    await new LocalDeviceStore(agent.storage).keep('agent');
    await new AgentKeyStore(agent.storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });

    // Act
    const act = agent.pairing.openPairing('Full', []);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
  });
});
