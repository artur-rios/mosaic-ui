import { describe, expect, it } from 'vitest';

import type { DeviceKeys } from '../../crypto/device-keys';
import { newDeviceKeys } from '../../testing/unlocked-vault';
import { randomKey } from '../../vault/vault-crypto';
import {
  DeviceListUntrustedError,
  openDeviceList,
  signDeviceList,
  type FolderDevice,
  type FolderDeviceList,
} from './folder-devices';

function deviceOf(id: string, keys: DeviceKeys, kind: 'Full' | 'Agent' = 'Full'): FolderDevice {
  return {
    id,
    name: `Device ${id}`,
    platform: 'Linux',
    client: kind === 'Agent' ? 'Cli' : 'App',
    kind,
    projects: kind === 'Agent' ? ['a1111111-0000-4000-8000-000000000000'] : null,
    encryptionPublicKey: keys.encryptionPublicKey,
    signingPublicKey: keys.signingPublicKey,
    addedAt: new Date('2026-12-13T10:00:00Z'),
  };
}

function listOf(...devices: FolderDevice[]): FolderDeviceList {
  return { version: 1, devices, removed: [], former: [], keysDue: { vaultKey: false, contentKeyIds: [] } };
}

describe('the folder device list', () => {
  it('given a list signed by a full device on it, when opened with the vault key, then answers the list and its signer', async () => {
    // Arrange
    const keys = await newDeviceKeys();
    const vaultKey = await randomKey();
    const list = {
      ...listOf(deviceOf('app', keys)),
      removed: [
        {
          id: 'old',
          kind: 'Full' as const,
          name: 'Old laptop',
          signingPublicKey: keys.signingPublicKey,
          removedAt: new Date('2026-12-12T10:00:00Z'),
          revisions: ['ab'],
        },
      ],
    };
    const bytes = await signDeviceList(list, { id: 'app', signingPrivateKey: keys.signingPrivateKey }, vaultKey);

    // Act
    const opened = await openDeviceList(bytes, vaultKey);

    // Assert
    expect(opened.signer).toBe('app');
    expect(opened.list).toEqual(list);
  });

  it('given a list, when its file is read, then it holds no private key and no vault key', async () => {
    // Arrange
    const keys = await newDeviceKeys();
    const vaultKey = await randomKey();

    // Act
    const text = new TextDecoder().decode(
      await signDeviceList(
        listOf(deviceOf('app', keys)),
        { id: 'app', signingPrivateKey: keys.signingPrivateKey },
        vaultKey,
      ),
    );

    // Assert
    expect(text).not.toContain(Buffer.from(keys.signingPrivateKey).toString('base64'));
    expect(text).not.toContain(Buffer.from(vaultKey).toString('base64'));
  });

  it('given a list signed with the right key but another vault key, when a full device opens it, then it is untrusted', async () => {
    // Arrange
    const keys = await newDeviceKeys();
    const bytes = await signDeviceList(
      listOf(deviceOf('app', keys)),
      { id: 'app', signingPrivateKey: keys.signingPrivateKey },
      await randomKey(),
    );

    // Act
    const act = openDeviceList(bytes, await randomKey());

    // Assert
    await expect(act).rejects.toThrow(DeviceListUntrustedError);
  });

  it('given a list signed by another vault, when an agent device opens it without a vault key, then only the signature is checked', async () => {
    // Arrange
    const keys = await newDeviceKeys();
    const bytes = await signDeviceList(
      listOf(deviceOf('app', keys)),
      { id: 'app', signingPrivateKey: keys.signingPrivateKey },
      await randomKey(),
    );

    // Act
    const opened = await openDeviceList(bytes, null);

    // Assert
    expect(opened.list.devices.map((device) => device.id)).toEqual(['app']);
  });

  it('given a list whose body was changed after signing, when opened, then it is untrusted', async () => {
    // Arrange
    const keys = await newDeviceKeys();
    const vaultKey = await randomKey();
    const bytes = await signDeviceList(
      listOf(deviceOf('app', keys)),
      { id: 'app', signingPrivateKey: keys.signingPrivateKey },
      vaultKey,
    );
    const file = JSON.parse(new TextDecoder().decode(bytes)) as { body: string };
    file.body = file.body.replace('Device app', 'Intruder');
    const changed = new TextEncoder().encode(JSON.stringify(file));

    // Act + Assert
    await expect(openDeviceList(changed, vaultKey)).rejects.toThrow(DeviceListUntrustedError);
    await expect(openDeviceList(changed, null)).rejects.toThrow(DeviceListUntrustedError);
  });

  it('given a list signed by a device it lists as an agent, when opened, then it is untrusted: only full devices sign it', async () => {
    // Arrange
    const full = await newDeviceKeys();
    const agent = await newDeviceKeys();
    const vaultKey = await randomKey();
    const bytes = await signDeviceList(
      listOf(deviceOf('app', full), deviceOf('agent', agent, 'Agent')),
      { id: 'app', signingPrivateKey: full.signingPrivateKey },
      vaultKey,
    );
    const file = JSON.parse(new TextDecoder().decode(bytes)) as { signer: string };
    file.signer = 'agent';

    // Act
    const act = openDeviceList(new TextEncoder().encode(JSON.stringify(file)), null);

    // Assert
    await expect(act).rejects.toThrow(DeviceListUntrustedError);
  });

  it('given a device not on the list, when it signs the list, then it is refused before anything is written', async () => {
    // Arrange
    const keys = await newDeviceKeys();

    // Act
    const act = signDeviceList(
      listOf(deviceOf('app', keys)),
      { id: 'stranger', signingPrivateKey: keys.signingPrivateKey },
      await randomKey(),
    );

    // Assert
    await expect(act).rejects.toThrow(TypeError);
  });

  it.each([['not json'], ['{"format":2}'], ['{"format":1,"body":"{}","signer":"x","signature":"","mac":""}']])(
    'given a file that is not a list this version reads (%s), when opened, then it is untrusted',
    async (text) => {
      // Act
      const act = openDeviceList(new TextEncoder().encode(text), null);

      // Assert
      await expect(act).rejects.toThrow(DeviceListUntrustedError);
    },
  );
});
