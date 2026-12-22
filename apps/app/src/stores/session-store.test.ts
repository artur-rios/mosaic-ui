import { describe, expect, it } from 'vitest';

import { createSessionStore } from './session-store';

describe('createSessionStore', () => {
  it('given a new store, when read, then the session has not ended', () => {
    // Act
    const store = createSessionStore();

    // Assert
    expect(store.getState().ended).toBe(false);
  });

  it('given the session ended, when the device signs in again, then it has resumed', () => {
    // Arrange
    const store = createSessionStore();
    store.getState().end();
    const ended = store.getState().ended;

    // Act
    store.getState().resume();

    // Assert
    expect(ended).toBe(true);
    expect(store.getState().ended).toBe(false);
  });

  it('given a new store, when read, then the device is not known to be signed in', () => {
    // Act
    const store = createSessionStore();

    // Assert
    expect(store.getState().signedIn).toBe(false);
  });

  it('given a stored session found at start, when the store is told, then the device is signed in', () => {
    // Arrange
    const store = createSessionStore();

    // Act
    store.getState().found(true);

    // Assert
    expect(store.getState()).toMatchObject({ signedIn: true, ended: false });
  });

  it('given a device that signed in, when its session ends, then it is no longer signed in', () => {
    // Arrange
    const store = createSessionStore();
    store.getState().resume();
    const signedIn = store.getState().signedIn;

    // Act
    store.getState().end();

    // Assert
    expect(signedIn).toBe(true);
    expect(store.getState()).toMatchObject({ signedIn: false, ended: true });
  });

  it('given a session that ended under a sign-out, when the device has signed out, then nothing says it ended (UC-06)', () => {
    // Arrange
    const store = createSessionStore();
    store.getState().resume();
    store.getState().end();

    // Act
    store.getState().signedOut();

    // Assert
    expect(store.getState()).toMatchObject({ signedIn: false, ended: false });
  });
});

describe('createSessionStore: why the session ended', () => {
  it.each(['removed', 'account-closed', 'ended'] as const)(
    'given the session ended as %s, when read, then it says why until the device signs in again',
    (reason) => {
      // Arrange
      const store = createSessionStore();

      // Act
      store.getState().end(reason);
      const ended = store.getState().endReason;
      store.getState().resume();

      // Assert
      expect(ended).toBe(reason);
      expect(store.getState().endReason).toBeNull();
    },
  );

  it('given no reason, when the session ends, then it simply ended', () => {
    // Arrange
    const store = createSessionStore();

    // Act
    store.getState().end();

    // Assert
    expect(store.getState().endReason).toBe('ended');
  });
});
