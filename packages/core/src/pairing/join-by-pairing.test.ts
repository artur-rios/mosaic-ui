import { describe, expect, it, vi } from 'vitest';

import type { DeviceSession } from '../accounts/accounts-client';
import { DeviceSessionStore } from '../accounts/device-session-store';
import { FakeClock } from '../testing/fake-clock';
import { MemoryPairing } from '../testing/memory-pairing';
import { MemoryRemote } from '../testing/memory-remote';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { sampleEnvelopes } from '../testing/sample-vault';
import {
  PERSONAL_KEY_ID,
  PROJECT_A_KEY_ID,
  PROJECT_B_KEY_ID,
  newDeviceKeys,
  unlockedVault,
} from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import { PersonalKeyUnknownError } from '../vault/errors';
import { sealKey } from '../vault/sealed-keys';
import { randomKey } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import { AddDevice } from './add-device';
import {
  PairingAlreadyRequestedError,
  PairingDeclinedError,
  PairingExpiredError,
  PairingNotFoundError,
  SealedKeyUnreadableError,
} from './errors';
import { deviceFingerprint } from './fingerprint';
import { JoinByPairing, type JoiningDevice } from './join-by-pairing';

const APP: JoiningDevice = { name: 'New laptop', platform: 'Linux', client: 'App' };
const CLI: JoiningDevice = { name: 'Build box', platform: 'Linux', client: 'Cli' };

async function setUp(options: { remote?: MemoryRemote } = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-04T12:00:00Z'));
  const pairing = new MemoryPairing({ clock });
  const adding = new AddDevice({ host: () => pairing, keys: () => Promise.resolve(vault.store) });
  const storage = new MemorySecureStorage();
  const deviceKeys = await newDeviceKeys();
  const sessions = new DeviceSessionStore(storage);
  const vaultKeys = new VaultKeyStore(storage);
  const agentKeys = new AgentKeyStore(storage);
  const sync = { vaultCreated: vi.fn(), vaultUnlocked: vi.fn() };
  const remoteFor = vi.fn<(session: DeviceSession | null) => MemoryRemote>(() => options.remote ?? vault.remote);
  const waits: number[] = [];
  let onWait: () => Promise<void> = () => Promise.resolve();
  const joining = new JoinByPairing({
    guest: () => pairing,
    deviceKeys: () => Promise.resolve(deviceKeys),
    saveSession: (session) => sessions.save(session),
    remoteFor,
    vaultKeys: () => Promise.resolve(vaultKeys),
    agentKeys: () => Promise.resolve(agentKeys),
    sync,
    wait: (ms) => {
      waits.push(ms);
      return onWait();
    },
  });
  return {
    vault,
    clock,
    pairing,
    adding,
    deviceKeys,
    sessions,
    vaultKeys,
    agentKeys,
    sync,
    remoteFor,
    waits,
    joining,
    whileWaiting: (work: () => Promise<void>) => {
      onWait = async () => {
        onWait = () => Promise.resolve();
        await work();
      };
    },
  };
}

describe('JoinByPairing', () => {
  it("given a request, when asked, then the pending pairing carries this device's fingerprint, the one the opening device computes from the keys it received", async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');

    // Act
    const pending = await t.joining.request({ code: opened.code }, APP);

    // Assert
    expect(pending.fingerprint).toBe(
      await deviceFingerprint(t.deviceKeys.encryptionPublicKey, t.deviceKeys.signingPublicKey),
    );
    const requester = (await t.adding.read(opened.pairingId)).requester;
    expect(
      requester === null ? null : await deviceFingerprint(requester.encryptionPublicKey, requester.signingPublicKey),
    ).toBe(pending.fingerprint);
  });

  it('given a full pairing approved while the new device waits, when it completes, then it holds the vault keys and its session, and sync is told', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code.toLowerCase() }, APP);
    t.whileWaiting(async () => t.adding.approve(await t.adding.read(opened.pairingId)));

    // Act
    const joined = await t.joining.complete(pending);

    // Assert
    expect(joined).toEqual({
      accountId: 'paired-account',
      deviceId: 'paired-device-1',
      deviceKind: 'Full',
      contentKeyIds: [],
    });
    expect(t.waits).toEqual([3000]);
    const kept = await t.vaultKeys.load();
    expect(kept?.vaultKey).toEqual(t.vault.keys.vaultKey);
    expect(kept?.personalKeyId).toBe(PERSONAL_KEY_ID);
    expect(kept?.contentKeys).toEqual(t.vault.keys.contentKeys);
    expect((await t.sessions.load())?.deviceId).toBe('paired-device-1');
    expect(t.remoteFor).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'access-1' }));
    expect(await t.agentKeys.load()).toBeNull();
    expect(t.sync.vaultUnlocked).toHaveBeenCalledOnce();
  });

  it("given the QR code's secret, when the new device asks with it, then the pairing is requested with this device's public keys", async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');

    // Act
    const pending = await t.joining.request({ pairingId: opened.pairingId, secret: opened.secret }, APP);

    // Assert
    expect(pending.deviceKind).toBe('Full');
    const state = await t.adding.read(opened.pairingId);
    expect(state.requester?.encryptionPublicKey).toEqual(t.deviceKeys.encryptionPublicKey);
    expect(state.requester?.signingPublicKey).toEqual(t.deviceKeys.signingPublicKey);
  });

  it("given an agent pairing for two projects, when the CLI completes it, then it holds those projects' keys alone", async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Agent', [PROJECT_A_KEY_ID, PROJECT_B_KEY_ID]);
    const pending = await t.joining.request({ code: opened.code }, CLI);
    await t.adding.approve(await t.adding.read(opened.pairingId));

    // Act
    const joined = await t.joining.complete(pending);

    // Assert
    expect(joined.deviceKind).toBe('Agent');
    expect(joined.contentKeyIds.sort()).toEqual([PROJECT_A_KEY_ID, PROJECT_B_KEY_ID]);
    const kept = await t.agentKeys.load();
    expect(kept?.contentKeys.get(PROJECT_A_KEY_ID)).toEqual(t.vault.keys.contentKeys.get(PROJECT_A_KEY_ID));
    expect(kept?.contentKeys.has(PERSONAL_KEY_ID)).toBe(false);
    expect(await t.vaultKeys.load()).toBeNull();
    expect(t.remoteFor).not.toHaveBeenCalled();
    expect(t.waits).toEqual([]);
  });

  it('given the User declines while the new device waits, when it completes, then it is told so and keeps nothing (AF-03)', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    t.whileWaiting(() => t.adding.decline(opened.pairingId));

    // Act
    const completing = t.joining.complete(pending);

    // Assert
    await expect(completing).rejects.toBeInstanceOf(PairingDeclinedError);
    expect(await t.sessions.load()).toBeNull();
    expect(t.sync.vaultUnlocked).not.toHaveBeenCalled();
  });

  it('given the pairing expires while the new device waits, when it completes, then it is told to start again (AF-01)', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    t.whileWaiting(() => {
      t.clock.advance(600_000);
      return Promise.resolve();
    });

    // Act
    const completing = t.joining.complete(pending);

    // Assert
    await expect(completing).rejects.toBeInstanceOf(PairingExpiredError);
  });

  it('given a wrong code, an expired code or one another device used, when asked with, then each says why (AF-01, AF-02, AF-04)', async () => {
    // Arrange
    const t = await setUp();
    const used = await t.adding.open('Full');
    await t.joining.request({ code: used.code }, APP);
    const expiring = await t.adding.open('Full');

    // Act
    const wrong = await t.joining.request({ code: 'ZZZZ-ZZZZ' }, APP).catch((error: unknown) => error);
    const second = await t.joining
      .request({ pairingId: used.pairingId, secret: used.secret }, APP)
      .catch((error: unknown) => error);
    t.clock.advance(600_000);
    const expired = await t.joining
      .request({ pairingId: expiring.pairingId, secret: expiring.secret }, APP)
      .catch((error: unknown) => error);

    // Assert
    expect(wrong).toBeInstanceOf(PairingNotFoundError);
    expect(second).toBeInstanceOf(PairingAlreadyRequestedError);
    expect(expired).toBeInstanceOf(PairingExpiredError);
  });

  it('given a vault key sealed to another device, when the new device completes, then the keys are refused and nothing is kept', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    const other = await newDeviceKeys();
    await t.pairing.approvePairing(opened.pairingId, [
      {
        contentKeyId: null,
        sealedKey: await sealKey(t.vault.keys.vaultKey, { kind: 'VaultKey' }, other.encryptionPublicKey),
      },
    ]);

    // Act
    const completing = t.joining.complete(pending);

    // Assert
    await expect(completing).rejects.toBeInstanceOf(SealedKeyUnreadableError);
    expect(await t.sessions.load()).toBeNull();
    expect(await t.vaultKeys.load()).toBeNull();
  });

  it("given a sealed vault key that is not this vault's, when the new device completes, then it opens no content key and nothing is kept", async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    const sealed = await sealKey(await randomKey(), { kind: 'VaultKey' }, t.deviceKeys.encryptionPublicKey);
    await t.pairing.approvePairing(opened.pairingId, [{ contentKeyId: null, sealedKey: sealed }]);

    // Act
    const completing = t.joining.complete(pending);

    // Assert
    await expect(completing).rejects.toBeInstanceOf(SealedKeyUnreadableError);
    expect(await t.sessions.load()).toBeNull();
    expect(await t.vaultKeys.load()).toBeNull();
  });

  it('given a remote that marks no personal key, when a full device completes, then it does not guess and keeps nothing', async () => {
    // Arrange
    const remote = new MemoryRemote();
    await remote.createVault({ envelopes: sampleEnvelopes(), contentKeys: [] });
    const t = await setUp({ remote });
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    await t.adding.approve(await t.adding.read(opened.pairingId));

    // Act
    const completing = t.joining.complete(pending);

    // Assert
    await expect(completing).rejects.toBeInstanceOf(PersonalKeyUnknownError);
    expect(await t.sessions.load()).toBeNull();
  });

  it('given an agent grant marked as the personal key, when the CLI completes, then it is refused', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Agent', [PROJECT_A_KEY_ID]);
    const pending = await t.joining.request({ code: opened.code }, CLI);
    await t.adding.approve(await t.adding.read(opened.pairingId));
    const claim = t.pairing.claimPairing.bind(t.pairing);
    vi.spyOn(t.pairing, 'claimPairing').mockImplementation(async (id, token) => {
      const answer = await claim(id, token);
      return answer.status === 'Claimed'
        ? { ...answer, sealedKeys: answer.sealedKeys.map((key) => ({ ...key, contentKeyKind: 'Personal' as const })) }
        : answer;
    });

    // Act
    const completing = t.joining.complete(pending);

    // Assert
    await expect(completing).rejects.toBeInstanceOf(SealedKeyUnreadableError);
    expect(await t.agentKeys.load()).toBeNull();
  });

  it('given a claim answered for another kind of device than asked, when completed, then it is refused', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    await t.adding.approve(await t.adding.read(opened.pairingId));

    // Act
    const completing = t.joining.complete({ ...pending, deviceKind: 'Agent' });

    // Assert
    await expect(completing).rejects.toBeInstanceOf(SealedKeyUnreadableError);
  });

  it('given a stop while waiting, when the new device is waiting, then it stops asking', async () => {
    // Arrange
    const t = await setUp();
    const opened = await t.adding.open('Full');
    const pending = await t.joining.request({ code: opened.code }, APP);
    const stop = new AbortController();
    t.whileWaiting(() => {
      stop.abort();
      return Promise.resolve();
    });

    // Act
    const completing = t.joining.complete(pending, stop.signal);

    // Assert
    await expect(completing).rejects.toThrow();
    expect(t.pairing.calls.filter((call) => call.method === 'claimPairing')).toHaveLength(1);
  });
});
