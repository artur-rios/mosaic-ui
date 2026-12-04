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
});
