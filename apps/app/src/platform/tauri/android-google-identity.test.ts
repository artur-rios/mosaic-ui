/* eslint-disable @typescript-eslint/prefer-promise-reject-errors -- a plugin or a command rejects with what it answers */
import { GoogleSignInCancelledError, GoogleSignInFailedError } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createAndroidGoogleIdentity } from './android-google-identity';
import type { Invoke } from './invoke';

function setup(invoke: Invoke) {
  const identity = createAndroidGoogleIdentity({ webClientId: 'web.apps.googleusercontent.com', invoke });
  if (identity.kind !== 'prompt') {
    throw new Error('The Android app waits for the token.');
  }
  return identity;
}

describe('Android Google identity', () => {
  it("given the person picks a Google account, when a token is obtained, then the plugin is asked for one for the web client and the attempt's nonce", async () => {
    // Arrange
    const invoke = vi.fn<Invoke>(() => Promise.resolve({ idToken: 'google.id.token' }));

    // Act
    const token = await setup(invoke).obtainIdToken('the-nonce');

    // Assert
    expect(token).toBe('google.id.token');
    expect(invoke).toHaveBeenCalledWith('plugin:mosaic-google|sign_in', {
      serverClientId: 'web.apps.googleusercontent.com',
      nonce: 'the-nonce',
    });
  });

  it('given the person closed the sheet (AF-03), when a token is obtained, then it was cancelled', async () => {
    // Arrange
    const invoke = vi.fn<Invoke>(() => Promise.reject({ message: 'Google sign-in was cancelled.', code: 'cancelled' }));

    // Act
    const error = await setup(invoke)
      .obtainIdToken('the-nonce')
      .catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInCancelledError);
  });

  it.each([
    ['a failure of the plugin', () => Promise.reject({ message: 'failed', code: 'failed' })],
    ['a failure without a code', () => Promise.reject(new Error('no plugin'))],
    ['an answer without a token', () => Promise.resolve({})],
  ])('given %s, when a token is obtained, then the sign-in failed', async (_why, answer) => {
    // Arrange
    const invoke = vi.fn<Invoke>(answer);

    // Act
    const error = await setup(invoke)
      .obtainIdToken('the-nonce')
      .catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInFailedError);
  });
});
