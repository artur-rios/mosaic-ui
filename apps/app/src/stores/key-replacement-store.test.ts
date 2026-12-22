import {
  KeyReplacementPausedError,
  PassphraseEmptyError,
  VaultSecretWrongError,
  type KeyReplacementProgress,
  type KeyReplacementResult,
  type KeysDue,
  type PreparedKeyReplacement,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createKeyReplacementStore, type KeyReplacementService } from './key-replacement-store';

const VAULT_DUE: KeysDue = { vaultKey: true, contentKeyIds: ['personal'], retiringKeyIds: [], claim: null };
const PROJECT_DUE: KeysDue = { vaultKey: false, contentKeyIds: ['project-1'], retiringKeyIds: [], claim: null };

function status(keysDue: KeysDue | null, change: Partial<Awaited<ReturnType<KeyReplacementService['status']>>> = {}) {
  const pending = keysDue !== null && (keysDue.vaultKey || keysDue.contentKeyIds.length > 0);
  return {
    pending,
    resumable: false,
    needsPassphrase: keysDue?.vaultKey === true,
    keysDue,
    claim: null,
    ...change,
  };
}

function prepared(result: KeyReplacementResult, progress: KeyReplacementProgress[] = []) {
  const confirm = vi.fn((onProgress?: (step: KeyReplacementProgress) => void) => {
    for (const step of progress) {
      onProgress?.(step);
    }
    return Promise.resolve(result);
  });
  const discard = vi.fn(() => Promise.resolve());
  const made: PreparedKeyReplacement = { recoveryKey: 'ABCD-EFGH-IJKL-MNOP', confirm, discard };
  return { made, confirm, discard };
}

function service(change: Partial<KeyReplacementService> = {}): KeyReplacementService {
  return {
    status: vi.fn(() => Promise.resolve(status(VAULT_DUE))),
    prepare: vi.fn(() => Promise.resolve(prepared({ state: 'replaced', vaultKey: true, reEncrypted: 2 }).made)),
    run: vi.fn(() => Promise.resolve<KeyReplacementResult>({ state: 'replaced', vaultKey: false, reEncrypted: 1 })),
    ...change,
  };
}

const now = () => Promise.resolve();

describe('the key replacement store (UC-59)', () => {
  it('given no keys due, when checked, then nothing is due', async () => {
    // Arrange
    const store = createKeyReplacementStore({
      replacement: () => service({ status: () => Promise.resolve(status(null)) }),
      yieldToRenderer: now,
    });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'none' });
  });

  it('given the vault key due, when checked, then the passphrase is asked for and nothing runs (step 2)', async () => {
    // Arrange
    const replacement = service();
    const store = createKeyReplacementStore({ replacement: () => replacement, yieldToRenderer: now });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({
      state: 'due',
      needsPassphrase: true,
      vaultKey: true,
      claim: null,
      problem: null,
    });
    expect(replacement.run).not.toHaveBeenCalled();
  });

  it("given an agent device's keys due, when checked, then they are replaced without asking (step 2)", async () => {
    // Arrange
    const replacement = service({ status: () => Promise.resolve(status(PROJECT_DUE)) });
    const store = createKeyReplacementStore({ replacement: () => replacement, yieldToRenderer: now });

    // Act
    await store.getState().check();

    // Assert
    expect(replacement.run).toHaveBeenCalledOnce();
    expect(store.getState().status).toEqual({ state: 'replaced', vaultKey: false, elsewhere: false });
  });

  it('given a replacement under way on this device, when checked, then it resumes (AF-01)', async () => {
    // Arrange
    const replacement = service({
      status: () => Promise.resolve(status(VAULT_DUE, { resumable: true, needsPassphrase: false })),
      run: vi.fn(() => Promise.resolve<KeyReplacementResult>({ state: 'replaced', vaultKey: true, reEncrypted: 3 })),
    });
    const store = createKeyReplacementStore({ replacement: () => replacement, yieldToRenderer: now });

    // Act
    await store.getState().check();

    // Assert
    expect(replacement.run).toHaveBeenCalledOnce();
    expect(store.getState().status).toMatchObject({ state: 'replaced', vaultKey: true });
  });

  it('given another device replacing the keys, when checked, then it says which and runs nothing (FR-VK-21)', async () => {
    // Arrange
    const claim = { deviceId: 'phone', deviceName: 'Phone', expiresAt: new Date('2026-12-14T10:02:00Z') };
    const replacement = service({ status: () => Promise.resolve(status(PROJECT_DUE, { claim })) });
    const store = createKeyReplacementStore({ replacement: () => replacement, yieldToRenderer: now });

    // Act
    await store.getState().check();

    // Assert
    expect(replacement.run).not.toHaveBeenCalled();
    expect(store.getState().status).toMatchObject({ state: 'due', claim, problem: { kind: 'held', name: 'Phone' } });
  });

  it('given the passphrase, when the replacement starts, then the new recovery key is shown and nothing is sent yet', async () => {
    // Arrange
    const { made, confirm } = prepared({ state: 'replaced', vaultKey: true, reEncrypted: 2 });
    const prepare = vi.fn(() => Promise.resolve(made));
    const replacement = service({ prepare });
    const store = createKeyReplacementStore({ replacement: () => replacement, yieldToRenderer: now });
    await store.getState().check();

    // Act
    await store.getState().start('correct horse battery staple');

    // Assert
    expect(prepare).toHaveBeenCalledWith('correct horse battery staple');
    expect(store.getState().status).toEqual({ state: 'saving-recovery-key', recoveryKey: 'ABCD-EFGH-IJKL-MNOP' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('given the recovery key saved, when confirmed, then the keys are replaced with progress shown (steps 3–5)', async () => {
    // Arrange
    const { made } = prepared({ state: 'replaced', vaultKey: true, reEncrypted: 2 }, [
      { step: 're-encrypting', done: 1, total: 2 },
    ]);
    const store = createKeyReplacementStore({
      replacement: () => service({ prepare: () => Promise.resolve(made) }),
      yieldToRenderer: now,
    });
    const seen: unknown[] = [];
    store.subscribe((state) => seen.push(state.status));
    await store.getState().check();
    await store.getState().start('correct horse battery staple');

    // Act
    await store.getState().confirmSaved();

    // Assert
    expect(seen).toContainEqual({ state: 'replacing', progress: { step: 're-encrypting', done: 1, total: 2 } });
    expect(store.getState().status).toEqual({ state: 'replaced', vaultKey: true, elsewhere: false });
  });

  it('given the recovery key shown, when the User cancels, then nothing is kept and the passphrase is asked again (AF-03)', async () => {
    // Arrange
    const { made, confirm, discard } = prepared({ state: 'replaced', vaultKey: true, reEncrypted: 0 });
    const store = createKeyReplacementStore({
      replacement: () => service({ prepare: () => Promise.resolve(made) }),
      yieldToRenderer: now,
    });
    await store.getState().check();
    await store.getState().start('correct horse battery staple');

    // Act
    await store.getState().discard();

    // Assert
    expect(discard).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    expect(store.getState().status).toMatchObject({ state: 'due', needsPassphrase: true, problem: null });
  });

  it.each<[Error, string]>([
    [new VaultSecretWrongError(), 'passphrase-wrong'],
    [new PassphraseEmptyError(), 'passphrase-empty'],
  ])('given %s, when the replacement starts, then it says so', async (error, kind) => {
    // Arrange
    const store = createKeyReplacementStore({
      replacement: () => service({ prepare: () => Promise.reject(error) }),
      yieldToRenderer: now,
    });
    await store.getState().check();

    // Act
    await store.getState().start('wrong');

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'due', needsPassphrase: true, problem: { kind } });
  });

  it('given the connection lost while re-encrypting, when confirmed, then it pauses, and resumes when asked (AF-04)', async () => {
    // Arrange
    const { made, confirm } = prepared({ state: 'none' });
    confirm.mockRejectedValueOnce(new KeyReplacementPausedError());
    const replacement = service({ prepare: () => Promise.resolve(made) });
    const store = createKeyReplacementStore({ replacement: () => replacement, yieldToRenderer: now });
    await store.getState().check();
    await store.getState().start('correct horse battery staple');
    await store.getState().confirmSaved();
    const paused = store.getState().status;

    // Act
    await store.getState().resume();

    // Assert
    expect(paused).toMatchObject({ state: 'due', needsPassphrase: false, problem: { kind: 'paused' } });
    expect(replacement.run).toHaveBeenCalledOnce();
    expect(store.getState().status).toMatchObject({ state: 'replaced' });
  });

  it('given another device replaced the vault key first, when confirmed, then its keys are taken and that is said', async () => {
    // Arrange
    const store = createKeyReplacementStore({
      replacement: () => service({ prepare: () => Promise.resolve(prepared({ state: 'replaced-elsewhere' }).made) }),
      yieldToRenderer: now,
    });
    await store.getState().check();
    await store.getState().start('correct horse battery staple');

    // Act
    await store.getState().confirmSaved();

    // Assert
    expect(store.getState().status).toEqual({ state: 'replaced', vaultKey: true, elsewhere: true });
  });

  it('given no sync, when checked, then nothing is due', async () => {
    // Arrange
    const store = createKeyReplacementStore({ replacement: null, yieldToRenderer: now });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'none' });
  });
});
