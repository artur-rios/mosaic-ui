import { PendingChangesError, type SignOutResult } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createSignOutStore } from './sign-out-store';

type SignOutCall = (options: { discardPendingChanges: boolean }) => Promise<SignOutResult>;

function bed(signOut: SignOutCall) {
  const calls = vi.fn<SignOutCall>(signOut);
  const signedOut = vi.fn<() => void>();
  const store = createSignOutStore({
    signOut: () => Promise.resolve({ signOut: calls }),
    onSignedOut: signedOut,
  });
  return { store, calls, signedOut };
}

/** A device with `pending` changes waiting: it signs out only when told to discard them. */
function withPending(pending: number, result: SignOutResult = { serverSession: 'ended' }): SignOutCall {
  return ({ discardPendingChanges }) =>
    discardPendingChanges || pending === 0 ? Promise.resolve(result) : Promise.reject(new PendingChangesError(pending));
}

describe('createSignOutStore', () => {
  it('given a new store, when read, then nothing is being signed out', () => {
    // Act
    const { store } = bed(withPending(0));

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });

  it('given no changes waiting, when the User signs out, then the device is signed out without a question (main flow)', async () => {
    // Arrange
    const { store, calls, signedOut } = bed(withPending(0));

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'signed-out', serverSession: 'ended' });
    expect(calls).toHaveBeenCalledExactlyOnceWith({ discardPendingChanges: false });
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it('given changes waiting, when the User signs out, then the app warns and nothing is signed out yet (step 1)', async () => {
    // Arrange
    const { store, signedOut } = bed(withPending(2));

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'confirming', pendingChanges: 2 });
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('given the warning, when the User cancels, then nothing is signed out (AF-01)', async () => {
    // Arrange
    const { store, calls, signedOut } = bed(withPending(2));
    await store.getState().start();

    // Act
    store.getState().cancel();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
    expect(calls).toHaveBeenCalledOnce();
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('given the warning, when the User signs out anyway, then the changes are discarded and the device signed out', async () => {
    // Arrange
    const { store, calls, signedOut } = bed(withPending(2));
    await store.getState().start();

    // Act
    await store.getState().confirm();

    // Assert
    expect(store.getState().status).toEqual({ state: 'signed-out', serverSession: 'ended' });
    expect(calls).toHaveBeenLastCalledWith({ discardPendingChanges: true });
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it('given the device offline, when the User signs out, then it is signed out and the session left to expire (AF-02)', async () => {
    // Arrange
    const { store, signedOut } = bed(withPending(0, { serverSession: 'not-ended' }));

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'signed-out', serverSession: 'not-ended' });
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it('given the secrets cannot be removed, when the User signs out, then the sign-out failed and the device stays signed in', async () => {
    // Arrange
    const { store, signedOut } = bed(() => Promise.reject(new Error('The keychain is locked.')));

    // Act
    await store.getState().start();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed' });
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('given a sign-out under way, when the User signs out again, then only one sign-out happens', async () => {
    // Arrange
    let finish: (result: SignOutResult) => void = () => undefined;
    const { store, calls } = bed(
      () =>
        new Promise<SignOutResult>((resolve) => {
          finish = resolve;
        }),
    );
    const first = store.getState().start();

    // Act
    await store.getState().start();
    await store.getState().confirm();
    finish({ serverSession: 'ended' });
    await first;

    // Assert
    expect(calls).toHaveBeenCalledOnce();
    expect(store.getState().status).toEqual({ state: 'signed-out', serverSession: 'ended' });
  });

  it('given a sign-out told on the sign-in screen, when it is dismissed, then the store is idle again', async () => {
    // Arrange
    const { store } = bed(withPending(0));
    await store.getState().start();

    // Act
    store.getState().dismiss();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });
});
