import {
  PassphraseMismatchError,
  UploadAgainSubscriptionRequiredError,
  VaultNotDeletedError,
  VaultUploadedElsewhereError,
  type MoveProgress,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { UploadAgainService } from '../platform/vault-move';
import { createUploadAgainStore, type UploadAgainProblem } from './upload-again-store';

function service(overrides: Partial<UploadAgainService> = {}): UploadAgainService & {
  uploadAgain: ReturnType<typeof vi.fn<UploadAgainService['uploadAgain']>>;
  prepareUploadAgain: ReturnType<typeof vi.fn<UploadAgainService['prepareUploadAgain']>>;
  checkUploadAgain: ReturnType<typeof vi.fn<UploadAgainService['checkUploadAgain']>>;
} {
  return {
    blocked: () => Promise.resolve(null),
    checkUploadAgain: vi.fn<UploadAgainService['checkUploadAgain']>(
      overrides.checkUploadAgain ?? (() => Promise.resolve({ items: 3, bytes: 2048 })),
    ),
    prepareUploadAgain: vi.fn<UploadAgainService['prepareUploadAgain']>(
      overrides.prepareUploadAgain ?? (() => Promise.resolve('RK-NEW')),
    ),
    uploadAgain: vi.fn<UploadAgainService['uploadAgain']>(
      overrides.uploadAgain ??
        ((onProgress?: (progress: MoveProgress) => void) => {
          onProgress?.({ done: 1, total: 3 });
          return Promise.resolve({ items: 3 });
        }),
    ),
    ...(overrides.blocked === undefined ? {} : { blocked: overrides.blocked }),
  };
}

describe('createUploadAgainStore (UC-76)', () => {
  it('given a deleted vault, when checked, chosen and confirmed, then the new recovery key shows before anything goes up, and once up the app syncs', async () => {
    // Arrange
    const upload = service();
    const onDone = vi.fn();
    const store = createUploadAgainStore({ upload, onDone });

    // Act
    await store.getState().check();
    const ready = store.getState().status;
    await store.getState().choose('correct horse', 'correct horse');
    const confirming = store.getState().status;
    const uploadedBeforeConfirm = upload.uploadAgain.mock.calls.length;
    await store.getState().confirm();

    // Assert
    expect(ready).toEqual({ state: 'ready', items: 3, bytes: 2048, problem: null });
    expect(confirming).toEqual({ state: 'confirming', items: 3, recoveryKey: 'RK-NEW' });
    expect(uploadedBeforeConfirm).toBe(0);
    expect(upload.prepareUploadAgain).toHaveBeenCalledWith('correct horse', 'correct horse');
    expect(store.getState().status).toEqual({ state: 'done', items: 3 });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('given two passphrases that differ, when chosen, then it says so and nothing goes up', async () => {
    // Arrange
    const upload = service({ prepareUploadAgain: vi.fn(() => Promise.reject(new PassphraseMismatchError())) });
    const store = createUploadAgainStore({ upload });
    await store.getState().check();

    // Act
    await store.getState().choose('one', 'two');

    // Assert
    expect(store.getState().status).toEqual({
      state: 'ready',
      items: 3,
      bytes: 2048,
      problem: { kind: 'passphrase-mismatch' },
    });
    expect(upload.uploadAgain).not.toHaveBeenCalled();
  });

  it.each<[Error, UploadAgainProblem]>([
    [new UploadAgainSubscriptionRequiredError(), { kind: 'subscription-required' }],
    [new VaultNotDeletedError(), { kind: 'not-deleted' }],
  ])('given the check refused (%s), when checked, then it says why', async (error, problem) => {
    // Arrange
    const store = createUploadAgainStore({ upload: service({ checkUploadAgain: vi.fn(() => Promise.reject(error)) }) });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'unable', problem });
  });

  it('given an agent device, when checked, then it is told to upload from a full device and nothing is read', async () => {
    // Arrange
    const upload = service({ blocked: vi.fn(() => Promise.resolve('agent' as const)) });
    const store = createUploadAgainStore({ upload });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'unable', problem: { kind: 'blocked', reason: 'agent' } });
    expect(upload.checkUploadAgain).not.toHaveBeenCalled();
  });

  it('given another device uploaded it first, when confirmed, then it says this device syncs with that one', async () => {
    // Arrange
    const onDone = vi.fn();
    const store = createUploadAgainStore({
      upload: service({ uploadAgain: vi.fn(() => Promise.reject(new VaultUploadedElsewhereError())) }),
      onDone,
    });
    await store.getState().check();
    await store.getState().choose('p', 'p');

    // Act
    await store.getState().confirm();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', problem: { kind: 'uploaded-elsewhere' } });
    expect(onDone).not.toHaveBeenCalled();
  });
});
