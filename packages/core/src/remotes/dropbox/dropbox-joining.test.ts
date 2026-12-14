import { describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../../crypto/device-keys';
import { LocalDeviceStore } from '../../keeping/device-vault';
import { AddDevice, agentReachWarning } from '../../pairing/add-device';
import { JoinByPairing, type JoiningDevice } from '../../pairing/join-by-pairing';
import { FakeDropbox } from '../../testing/fake-dropbox';
import { fakeDropboxClient } from '../../testing/fake-dropbox-client';
import { AgentKeyStore } from '../../vault/agent-keys';
import { VaultCreation } from '../../vault/create-vault';
import { VaultUnlock } from '../../vault/unlock-vault';
import { VaultKeyStore } from '../../vault/vault-keys';
import { FolderPairing } from '../folder/folder-pairing';
import { folderSelf } from '../folder/folder-self';
import { DropboxRemote } from './dropbox-remote';

// A new vault in Dropbox, and a second device joining it by the passphrase (UC-10) or by pairing files (UC-11,
// FR-DV-08), with FR-RM-06's warning for an agent device: the folder remote's logic over Mosaic's app folder.

const LIGHT = { opsLimit: 1, memLimit: 8192 };
const PASSPHRASE = 'correct horse battery staple';
const LAPTOP: JoiningDevice = { name: 'Laptop', platform: 'Linux', client: 'App' };
const TERMINAL: JoiningDevice = { name: 'Terminal', platform: 'Linux', client: 'Cli' };

/** A device connected to the account: its storage, its Dropbox remote and its pairing. */
async function device(fake: FakeDropbox, accountId: string | undefined, describe: JoiningDevice, joined: boolean) {
  const connection = await fakeDropboxClient(fake, accountId);
  const { storage } = connection;
  const remote = new DropboxRemote(connection.client, {
    program: describe.name,
    expectsVault: joined,
    self: folderSelf(
      () => Promise.resolve(storage),
      () => describe,
    ),
  });
  const pairing = new FolderPairing(remote.dropboxFiles, remote);
  return { ...connection, remote, pairing };
}

/** A new vault made in an empty app folder (UC-54 step 5, UC-09) by the laptop. */
async function newVault() {
  const fake = new FakeDropbox();
  const laptop = await device(fake, undefined, LAPTOP, false);
  await new LocalDeviceStore(laptop.storage).ensure();
  const creation = new VaultCreation({
    remote: () => laptop.remote,
    keys: () => Promise.resolve(new VaultKeyStore(laptop.storage)),
    projects: { list: () => Promise.resolve(['project-a']) },
    limits: LIGHT,
  });
  await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();
  await laptop.remote.listChanges(null);
  return { fake, laptop };
}

describe('a vault in Dropbox (UC-57, UC-54 step 5)', () => {
  it('given an empty app folder, when the laptop creates the vault, then Dropbox holds its envelopes and keys and the laptop on the signed device list', async () => {
    // Act
    const { fake, laptop } = await newVault();

    // Assert
    expect(fake.paths(laptop.accountId)).toEqual(
      expect.arrayContaining(['/vault/envelopes', '/vault/devices', expect.stringMatching(/^\/keys\//u)]),
    );
    expect((await laptop.remote.listDevices()).devices.map((each) => each.name)).toEqual(['Laptop']);
  });

  it('given the vault in Dropbox, when a second device joins with the passphrase, then it holds the vault key (UC-10)', async () => {
    // Arrange
    const { fake, laptop } = await newVault();
    const phone = await device(fake, laptop.accountId, TERMINAL, false);
    await new LocalDeviceStore(phone.storage).ensure();
    const keys = new VaultKeyStore(phone.storage);

    // Act
    await new VaultUnlock({ remote: () => phone.remote, keys: () => Promise.resolve(keys) }).unlock(PASSPHRASE);
    await phone.remote.listChanges(null);

    // Assert
    expect((await keys.load())?.vaultKey).toEqual((await new VaultKeyStore(laptop.storage).load())?.vaultKey);
    expect((await laptop.remote.listDevices()).devices.map((each) => each.name)).toEqual(['Laptop', 'Terminal']);
  });

  it.each([
    ['a full device', 'Full' as const],
    ['an agent device, with the warning that it reaches every file there (FR-RM-06)', 'Agent' as const],
  ])(
    'given the vault in Dropbox, when %s joins by pairing files, then it is listed and holds its keys (UC-11, FR-DV-08)',
    async (_, kind) => {
      // Arrange
      const { fake, laptop } = await newVault();
      const terminal = await device(fake, laptop.accountId, TERMINAL, false);
      const adding = new AddDevice({
        host: () => laptop.pairing,
        keys: () => Promise.resolve(new VaultKeyStore(laptop.storage)),
      });
      const joining = new JoinByPairing({
        guest: () => terminal.pairing,
        deviceKeys: () => loadOrCreateDeviceKeys(terminal.storage),
        saveSession: () => Promise.reject(new Error('Dropbox gives no session')),
        saveDeviceId: (id) => new LocalDeviceStore(terminal.storage).keep(id),
        remoteFor: () => terminal.remote,
        vaultKeys: () => Promise.resolve(new VaultKeyStore(terminal.storage)),
        agentKeys: () => Promise.resolve(new AgentKeyStore(terminal.storage)),
        wait: () => Promise.resolve(),
      });
      const keys = await new VaultKeyStore(laptop.storage).load();
      const projectKey = [...(keys?.contentKeys.keys() ?? [])].find((id) => id !== keys?.personalKeyId) ?? '';
      const opened = await adding.open(kind, kind === 'Agent' ? [projectKey] : undefined);

      // Act
      const pending = await joining.request({ code: opened.code }, TERMINAL);
      await adding.approve(await adding.read(opened.pairingId));
      const joined = await joining.complete(pending);

      // Assert
      expect(joined.deviceKind).toBe(kind);
      const listed = (await laptop.remote.listDevices()).devices.find((each) => each.id === joined.deviceId);
      expect(listed).toMatchObject({ name: 'Terminal', kind });
      expect(fake.paths(laptop.accountId).some((path) => path.startsWith(`/pairing/${opened.pairingId}/`))).toBe(true);
      expect(agentReachWarning(laptop.pairing.remoteKind)).toBe(
        "This agent device will reach every file of Mosaic's folder in Dropbox, but it can decrypt only its projects.",
      );
    },
  );

  it('given a device on the signed list, when the laptop removes it, then the list names it removed (FR-DV-09)', async () => {
    // Arrange
    const { fake, laptop } = await newVault();
    const phone = await device(fake, laptop.accountId, TERMINAL, false);
    await new LocalDeviceStore(phone.storage).ensure();
    await new VaultUnlock({
      remote: () => phone.remote,
      keys: () => Promise.resolve(new VaultKeyStore(phone.storage)),
    }).unlock(PASSPHRASE);
    await phone.remote.listChanges(null);
    const phoneId = (await new LocalDeviceStore(phone.storage).load()) ?? '';

    // Act
    const removed = await laptop.remote.removeDevice(phoneId);

    // Assert
    expect(removed).toMatchObject({ deviceId: phoneId, keysDue: { vaultKey: true } });
    expect((await laptop.remote.listDevices()).devices.map((each) => each.name)).toEqual(['Laptop']);
  });
});
