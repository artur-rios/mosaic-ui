import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import {
  AgentDeviceMustBeCliError,
  AgentProjectsRequiredError,
  PairingFinishedError,
  PairingNotFoundError,
} from '../pairing/errors';
import { MemoryPairing } from './memory-pairing';

const DEVICE = {
  name: '',
  platform: 'Linux' as const,
  client: 'App' as const,
  encryptionPublicKey: new Uint8Array([1]),
  signingPublicKey: new Uint8Array([2]),
};

describe('MemoryPairing', () => {
  it('given an agent device, when it opens, reads, approves or declines a pairing, then it is refused as the server refuses it', async () => {
    // Arrange
    const pairing = new MemoryPairing({ hostKind: 'Agent' });

    // Act and Assert
    await expect(pairing.openPairing('Full', [])).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(pairing.getPairing('id')).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(pairing.approvePairing('id', [])).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(pairing.declinePairing('id')).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given an agent pairing without projects or requested by the app, when used, then each is refused', async () => {
    // Arrange
    const pairing = new MemoryPairing();
    const opened = await pairing.openPairing('Agent', ['key']);

    // Act and Assert
    await expect(pairing.openPairing('Agent', [])).rejects.toBeInstanceOf(AgentProjectsRequiredError);
    await expect(pairing.requestPairing({ code: opened.code }, DEVICE)).rejects.toBeInstanceOf(
      AgentDeviceMustBeCliError,
    );
  });

  it('given a requested pairing, when approved with keys it does not hand over or declined after approval, then each is refused', async () => {
    // Arrange
    const pairing = new MemoryPairing();
    const opened = await pairing.openPairing('Full', []);
    await pairing.requestPairing({ code: opened.code }, DEVICE);

    // Act and Assert
    await expect(pairing.approvePairing(opened.pairingId, [])).rejects.toBeInstanceOf(TypeError);
    await pairing.approvePairing(opened.pairingId, [{ contentKeyId: null, sealedKey: new Uint8Array([9]) }]);
    await expect(pairing.declinePairing(opened.pairingId)).rejects.toBeInstanceOf(PairingFinishedError);
    await expect(pairing.approvePairing(opened.pairingId, [])).rejects.toBeInstanceOf(PairingFinishedError);
    expect((await pairing.getPairing(opened.pairingId)).requester?.name).toBe('Linux');
  });

  it('given a claimed pairing or a wrong token, when claimed, then it is not found, and an unknown pairing is not read', async () => {
    // Arrange
    const pairing = new MemoryPairing();
    const opened = await pairing.openPairing('Full', []);
    const request = await pairing.requestPairing({ code: opened.code }, DEVICE);
    await pairing.approvePairing(opened.pairingId, [{ contentKeyId: null, sealedKey: new Uint8Array([9]) }]);
    await pairing.claimPairing(opened.pairingId, request.claimToken);

    // Act and Assert
    await expect(pairing.claimPairing(opened.pairingId, request.claimToken)).rejects.toBeInstanceOf(
      PairingNotFoundError,
    );
    await expect(pairing.claimPairing('unknown', 'token')).rejects.toBeInstanceOf(PairingNotFoundError);
    await expect(pairing.getPairing('unknown')).rejects.toBeInstanceOf(PairingNotFoundError);
    expect((await pairing.getPairing(opened.pairingId)).requester).toBeNull();
  });

  it('given a failure queued for a method, when it is called, then it fails once with it', async () => {
    // Arrange
    const pairing = new MemoryPairing();
    const failure = new Error('offline');
    pairing.failNext('openPairing', failure);

    // Act and Assert
    await expect(pairing.openPairing('Full', [])).rejects.toBe(failure);
    await expect(pairing.openPairing('Full', [])).resolves.toMatchObject({ deviceKind: 'Full' });
  });
});
