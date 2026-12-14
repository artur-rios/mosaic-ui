import {
  DeviceSessionStore,
  KeyReplacementStore,
  passphraseBytes,
  parseRecoveryKey,
  SessionEndedError,
  unwrapVaultKey,
} from '@mosaic/core';
import {
  keyReplacementWorld,
  LIGHT,
  PASSPHRASE,
  PERSONAL,
  PROJECT_A,
  type World,
  type WorldDevice,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { formatRemoveDevice, removeDevice } from './devices';
import { formatReplaceKeys, replaceKeys } from './keys';
import { syncNow } from './sync';

// UC-59 from the CLI, a full device of a vault on a server (the in-memory remote answering as one), with real keys.

const TEXT = new TextEncoder();
let world: World | null = null;

afterEach(() => {
  world?.close();
  world = null;
});

function stdin(text: string): Terminal {
  return {
    interactive: false,
    ask: () => Promise.reject(new Error('Not asked.')),
    readStdin: () => Promise.resolve(text),
  };
}

function answering(...answers: string[]) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answers.shift() ?? ''));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

/** The CLI as `device`, a full device of the world's server vault: its keychain, its data folder and the remote. */
async function cliOf(w: World, device: WorldDevice, terminal: Terminal = stdin('')) {
  await new DeviceSessionStore(device.storage).save({
    accountId: 'account',
    deviceId: device.id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  return createFakeServices({
    terminal,
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => defined(w.memory).as(device.id),
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage: device.storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store: device.store,
        vault: device.vaultFiles,
        trash: device.trash,
        migration: { applied: 0, schemaVersion: 2 },
        close: () => undefined,
      }),
  });
}

/** A server vault with the CLI, a phone and a tablet (full devices), an agent device, and a note on each key. */
async function vault() {
  world = await keyReplacementWorld('server');
  const cli = await world.device('Mosaic CLI on Linux');
  const phone = await world.device('Phone');
  const tablet = await world.device('Tablet');
  const agent = await world.device('Agent', { agentOf: [PROJECT_A] });
  await phone.engine.save({ kind: 'note', name: 'mine', body: TEXT.encode('mine'), contentKeyId: PERSONAL });
  await phone.engine.save({ kind: 'note', name: 'shared', body: TEXT.encode('shared'), contentKeyId: PROJECT_A });
  await phone.engine.sync();
  await cli.engine.sync();
  return { w: world, cli, phone, tablet, agent };
}

const warn = () => undefined;

/** `value`, which the test expects there. */
function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

describe('mosaic device remove, replacing the keys (UC-59)', () => {
  it('given the passphrase on standard input and --yes, when a full device is removed, then the keys are replaced and the new recovery key is in the result', async () => {
    // Arrange
    const { w, cli, phone, tablet } = await vault();
    const services = await cliOf(w, cli, stdin(`${PASSPHRASE}\n`));
    const progress: string[] = [];

    // Act
    const report = await removeDevice(
      services,
      { deviceId: tablet.id, yes: true, passphraseStdin: true, input: false, limits: LIGHT },
      (code, message) => {
        if (code === 'key-replacement-progress') {
          progress.push(message);
        }
      },
    );

    // Assert
    expect(report).toMatchObject({ removed: true, keyReplacement: 'replaced', reEncrypted: 2 });
    expect(progress.at(-1)).toBe('Re-encrypted 2 of 2 items.');
    const envelopes = await defined(w.memory).getEnvelopes();
    const newKey = await unwrapVaultKey(
      defined(envelopes).recovery,
      parseRecoveryKey(defined(report.recoveryKey)),
      'recovery',
    );
    expect(await unwrapVaultKey(defined(envelopes).passphrase, passphraseBytes(PASSPHRASE), 'passphrase')).toEqual(
      newKey,
    );
    expect(await defined(w.memory).vaultKeyVersion()).toBe(2);
    expect(formatRemoveDevice(report)).toContain(`  ${defined(report.recoveryKey)}`);
    await phone.engine.sync();
    expect((await phone.vault())?.vaultKey).toEqual(newKey);
  });

  it('given a person at a terminal who does not say they saved the new recovery key, when a full device is removed, then it is removed and nothing is replaced (AF-03)', async () => {
    // Arrange
    const { w, cli, tablet } = await vault();
    const { terminal, ask } = answering('y', PASSPHRASE, 'n');
    const services = await cliOf(w, cli, terminal);

    // Act
    const report = await removeDevice(services, { deviceId: tablet.id, input: true, limits: LIGHT }, warn);

    // Assert
    expect(report).toMatchObject({ removed: true, keyReplacement: 'passphrase-needed' });
    expect(report.recoveryKey).toBeUndefined();
    expect(ask.mock.calls[2]?.[0]).toContain('New recovery key, shown once.');
    expect(await defined(w.memory).vaultKeyVersion()).toBe(1);
    expect(await new KeyReplacementStore(cli.storage).load()).toBeNull();
    expect((await defined(w.memory).listDevices()).keysDue).toMatchObject({ vaultKey: true });
    expect(formatRemoveDevice(report)).toContain('run `mosaic keys replace`');
  });

  it('given a wrong passphrase on standard input, when a full device is removed, then nothing is removed or replaced', async () => {
    // Arrange
    const { w, cli, tablet } = await vault();
    const services = await cliOf(w, cli, stdin('not the passphrase\n'));

    // Act
    const act = removeDevice(
      services,
      { deviceId: tablet.id, yes: true, passphraseStdin: true, input: false, limits: LIGHT },
      warn,
    );

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-secret-wrong' });
    expect((await defined(w.memory).listDevices()).devices.map((each) => each.id)).toContain(tablet.id);
  });

  it('given --no-input and no passphrase, when a full device is removed, then its keys stay due for `mosaic keys replace`', async () => {
    // Arrange
    const { w, cli, tablet } = await vault();
    const services = await cliOf(w, cli);

    // Act
    const report = await removeDevice(services, { deviceId: tablet.id, yes: true, input: false, limits: LIGHT }, warn);

    // Assert
    expect(report).toMatchObject({ keyReplacement: 'passphrase-needed', keysDue: { vaultKey: true } });
    expect(await defined(w.memory).vaultKeyVersion()).toBe(1);
  });

  it("given an agent device, when it is removed, then its projects' keys are replaced without asking", async () => {
    // Arrange
    const { w, cli, agent } = await vault();
    const services = await cliOf(w, cli);

    // Act
    const report = await removeDevice(services, { deviceId: agent.id, yes: true, input: false }, warn);

    // Assert
    expect(report).toMatchObject({
      keyReplacement: 'replaced',
      keysDue: { vaultKey: false, contentKeyIds: [PROJECT_A] },
    });
    expect((await defined(w.memory).listContentKeys()).map((key) => key.keyId)).not.toContain(PROJECT_A);
    expect(formatRemoveDevice(report)).toContain("The projects' keys are replaced");
  });
});

describe('mosaic keys replace (UC-59)', () => {
  it('given keys due from an earlier removal, when replaced with the passphrase, then they are', async () => {
    // Arrange
    const { w, cli, tablet } = await vault();
    await defined(w.memory).removeDevice(tablet.id);
    const services = await cliOf(w, cli, stdin(PASSPHRASE));

    // Act
    const report = await replaceKeys(services, { passphraseStdin: true, yes: true, input: false, limits: LIGHT }, warn);

    // Assert
    expect(report).toMatchObject({ keyReplacement: 'replaced', vaultKey: true, reEncrypted: 2 });
    expect(report.recoveryKey).toMatch(/^[A-Z0-9-]+$/u);
    expect(formatReplaceKeys(report)).toContain('`mosaic vault change-passphrase`');
  });

  it('given no keys due, when replaced, then nothing is', async () => {
    // Arrange
    const { w, cli } = await vault();
    const services = await cliOf(w, cli);

    // Act
    const report = await replaceKeys(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ keyReplacement: 'none', vaultKey: false, reEncrypted: 0 });
    expect(formatReplaceKeys(report)).toBe('No keys are due to be replaced.');
  });

  it('given the vault key due and no passphrase to read, when replaced, then it says how to give one', async () => {
    // Arrange
    const { w, cli, tablet } = await vault();
    await defined(w.memory).removeDevice(tablet.id);
    const services = await cliOf(w, cli);

    // Act
    const act = replaceKeys(services, { input: false }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage' });
    await expect(act).rejects.toThrow(/--passphrase-stdin/u);
  });

  it('given another device replacing the keys, when replaced, then it is refused naming it (exit 8)', async () => {
    // Arrange
    const { w, cli, phone, tablet } = await vault();
    await defined(w.memory).removeDevice(tablet.id);
    await defined(w.memory).as(phone.id).claimKeyReplacement();
    const services = await cliOf(w, cli, stdin(PASSPHRASE));

    // Act
    const act = replaceKeys(services, { passphraseStdin: true, yes: true, input: false, limits: LIGHT }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'key-replacement-held' });
    await expect(act).rejects.toThrow(/^Phone is replacing/u);
    expect(exitCodeFor('key-replacement-held')).toBe(8);
  });

  it('given an agent CLI, when it replaces keys, then it is refused', async () => {
    // Arrange
    const { w, agent } = await vault();
    const services = await cliOf(w, agent);

    // Act
    const act = replaceKeys(services, { input: false }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'agent-device-refused' });
  });
});

describe('mosaic sync and keys due (UC-59 step 2)', () => {
  it("given an agent device's keys due, when a full CLI syncs, then they are replaced without asking", async () => {
    // Arrange
    const { w, cli, agent } = await vault();
    await defined(w.memory).removeDevice(agent.id);
    const services = await cliOf(w, cli);
    const warnings: string[] = [];

    // Act
    await syncNow(services, (code) => warnings.push(code));

    // Assert
    expect(warnings).toContain('keys-replaced');
    expect((await defined(w.memory).listDevices()).keysDue).toMatchObject({ contentKeyIds: [], retiringKeyIds: [] });
  });

  it('given the vault key due, when a full CLI syncs, then it says to replace it', async () => {
    // Arrange
    const { w, cli, tablet } = await vault();
    await defined(w.memory).removeDevice(tablet.id);
    const services = await cliOf(w, cli);
    const warnings: string[] = [];

    // Act
    await syncNow(services, (_code, message) => warnings.push(message));

    // Assert
    expect(warnings).toContain(
      "A removed device held the vault's keys, which are due to be replaced: run `mosaic keys replace`, which asks for the vault passphrase.",
    );
    expect(await defined(w.memory).vaultKeyVersion()).toBe(1);
  });
});
