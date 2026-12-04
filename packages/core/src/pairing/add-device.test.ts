import { describe, expect, it } from 'vitest';

import { MemoryPairing } from '../testing/memory-pairing';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { openSealedKey } from '../vault/sealed-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { AddDevice, agentReachWarning } from './add-device';
import { AgentProjectsRequiredError, PairingFinishedError, VaultLockedError } from './errors';
import {
  PERSONAL_KEY_ID,
  PROJECT_A_KEY_ID,
  PROJECT_B_KEY_ID,
  newDeviceKeys,
  unlockedVault,
} from '../testing/unlocked-vault';

async function setUp(projects: string[] = []) {
  const vault = await unlockedVault();
  const pairing = new MemoryPairing();
  const adding = new AddDevice({
    host: () => pairing,
    keys: () => Promise.resolve(vault.store),
    projects: { list: () => Promise.resolve(projects) },
  });
  return { vault, pairing, adding };
}

async function requested(pairing: MemoryPairing, code: string, client: 'App' | 'Cli' = 'App') {
  const keys = await newDeviceKeys();
  await pairing.requestPairing(
    { code },
    {
      name: 'New laptop',
      platform: 'Linux',
      client,
      encryptionPublicKey: keys.encryptionPublicKey,
      signingPublicKey: keys.signingPublicKey,
    },
  );
  return { publicKey: keys.encryptionPublicKey, privateKey: keys.encryptionPrivateKey };
}

describe('AddDevice', () => {
  it('given an unlocked full device, when it opens a pairing for a full device, then the pairing hands over no project', async () => {
    // Arrange
    const { adding, pairing } = await setUp();

    // Act
    const opened = await adding.open('Full', [PROJECT_A_KEY_ID]);

    // Assert
    expect(opened.deviceKind).toBe('Full');
    expect(opened.contentKeyIds).toEqual([]);
    expect(pairing.calls).toEqual([{ method: 'openPairing', args: ['Full', []] }]);
  });

  it('given a device that holds no vault keys, when it opens a pairing, then it is told to unlock first', async () => {
    // Arrange
    const pairing = new MemoryPairing();
    const adding = new AddDevice({
      host: () => pairing,
      keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
    });

    // Act
    const opening = adding.open('Full');

    // Assert
    await expect(opening).rejects.toBeInstanceOf(VaultLockedError);
    expect(pairing.calls).toEqual([]);
  });

  it('given an agent device without projects, when its pairing is opened, then it asks for at least one (AF-07)', async () => {
    // Arrange
    const { adding, pairing } = await setUp();

    // Act
    const opening = adding.open('Agent', []);

    // Assert
    await expect(opening).rejects.toBeInstanceOf(AgentProjectsRequiredError);
    expect(pairing.calls).toEqual([]);
  });

  it('given the personal key or a key this device does not hold, when an agent pairing is opened with it, then it is refused', async () => {
    // Arrange
    const { adding } = await setUp();

    // Act and Assert
    await expect(adding.open('Agent', [PERSONAL_KEY_ID])).rejects.toBeInstanceOf(TypeError);
    await expect(adding.open('Agent', ['d4444444-0000-4000-8000-000000000000'])).rejects.toBeInstanceOf(TypeError);
  });

  it('given projects on the device, when the pairable ones are listed, then each comes with its content key and unknown ones are left out', async () => {
    // Arrange
    const { adding } = await setUp(['project-a', 'project-b', 'project-unknown']);

    // Act
    const projects = await adding.pairableProjects();

    // Assert
    expect(projects).toEqual([
      { projectId: 'project-a', contentKeyId: PROJECT_A_KEY_ID },
      { projectId: 'project-b', contentKeyId: PROJECT_B_KEY_ID },
    ]);
  });

  it('given no projects on the device, when the pairable ones are listed, then there are none (AF-07 until M-04)', async () => {
    // Arrange
    const { adding } = await setUp();

    // Act and Assert
    expect(await adding.pairableProjects()).toEqual([]);
  });

  it('given a requested full pairing, when approved, then the vault key is sealed to the requesting device alone', async () => {
    // Arrange
    const { adding, pairing, vault } = await setUp();
    const opened = await adding.open('Full');
    const receiver = await requested(pairing, opened.code);
    const state = await adding.read(opened.pairingId);

    // Act
    await adding.approve(state);

    // Assert
    const [sealed] = pairing.sealedKeysOf(opened.pairingId) ?? [];
    expect(sealed?.contentKeyId).toBeNull();
    expect(await openSealedKey(sealed?.sealedKey ?? new Uint8Array(), { kind: 'VaultKey' }, receiver)).toEqual(
      vault.keys.vaultKey,
    );
    expect(state.requester?.name).toBe('New laptop');
  });

  it("given a requested agent pairing, when approved, then each project's content key is sealed to it, and never the personal key", async () => {
    // Arrange
    const { adding, pairing, vault } = await setUp();
    const opened = await adding.open('Agent', [PROJECT_B_KEY_ID, PROJECT_A_KEY_ID]);
    const receiver = await requested(pairing, opened.code, 'Cli');

    // Act
    await adding.approve(await adding.read(opened.pairingId));

    // Assert
    const sealed = pairing.sealedKeysOf(opened.pairingId) ?? [];
    expect(sealed.map((key) => key.contentKeyId).sort()).toEqual([PROJECT_A_KEY_ID, PROJECT_B_KEY_ID]);
    for (const key of sealed) {
      const keyId = key.contentKeyId ?? '';
      const target = { kind: 'ContentKey', keyId, contentKeyKind: 'Project' } as const;
      expect(await openSealedKey(key.sealedKey, target, receiver)).toEqual(vault.keys.contentKeys.get(keyId));
    }
  });

  it('given a pairing no device asked for, when approved, then it is refused and nothing is sent', async () => {
    // Arrange
    const { adding, pairing } = await setUp();
    const opened = await adding.open('Full');

    // Act
    const approving = adding.approve(await adding.read(opened.pairingId));

    // Assert
    await expect(approving).rejects.toBeInstanceOf(PairingFinishedError);
    expect(pairing.calls.map((call) => call.method)).not.toContain('approvePairing');
  });

  it('given an agent pairing naming the personal key, when approved, then the personal key is never sealed', async () => {
    // Arrange
    const { adding, pairing } = await setUp();
    const opened = await adding.open('Agent', [PROJECT_A_KEY_ID]);
    await requested(pairing, opened.code, 'Cli');
    const state = await adding.read(opened.pairingId);

    // Act
    const approving = adding.approve({ ...state, contentKeyIds: [PERSONAL_KEY_ID] });

    // Assert
    await expect(approving).rejects.toBeInstanceOf(TypeError);
    expect(pairing.sealedKeysOf(opened.pairingId)).toBeNull();
  });

  it('given a requested pairing, when declined, then it is closed (AF-03)', async () => {
    // Arrange
    const { adding, pairing } = await setUp();
    const opened = await adding.open('Full');
    await requested(pairing, opened.code);

    // Act
    await adding.decline(opened.pairingId);

    // Assert
    expect((await adding.read(opened.pairingId)).status).toBe('Declined');
  });

  it('given a folder or a drive, when an agent device is added, then the warning says it reaches every file (AF-06)', () => {
    // Act and Assert
    expect(agentReachWarning('server')).toBeNull();
    expect(agentReachWarning('folder')).toContain('every file');
    expect(agentReachWarning('dropbox')).toContain('decrypt only its projects');
  });
});
