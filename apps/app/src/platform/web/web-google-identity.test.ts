import { describe, expect, it } from 'vitest';

import { GOOGLE_CALLBACK_PATH } from '../google-identity';
import { createWebGoogleIdentity, GOOGLE_ATTEMPT_KEY } from './web-google-identity';

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

function setup() {
  const storage = memoryStorage();
  const visited: string[] = [];
  const identity = createWebGoogleIdentity({
    clientId: 'web.apps.googleusercontent.com',
    origin: 'https://mosaic.example.net',
    storage,
    assign: (url) => visited.push(url),
  });
  if (identity.kind !== 'redirect') {
    throw new Error('The web version signs in through a redirect.');
  }
  return { identity, storage, visited };
}

describe('web Google identity', () => {
  it("given an attempt, when it begins, then the page goes to Google asking for an ID token back on the callback, bound to the attempt's nonce and state", () => {
    // Arrange
    const { identity, storage, visited } = setup();

    // Act
    identity.begin({ nonce: 'the-nonce', invitationCode: 'ABCD-EFGH', returnTo: '/invitation?code=ABCD-EFGH' });

    // Assert
    const url = new URL(visited[0] ?? '');
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe('web.apps.googleusercontent.com');
    expect(url.searchParams.get('response_type')).toBe('id_token');
    expect(url.searchParams.get('redirect_uri')).toBe(`https://mosaic.example.net${GOOGLE_CALLBACK_PATH}`);
    expect(url.searchParams.get('nonce')).toBe('the-nonce');
    const stored = JSON.parse(storage.items.get(GOOGLE_ATTEMPT_KEY) ?? '') as Record<string, unknown>;
    expect(stored).toEqual({
      nonce: 'the-nonce',
      state: url.searchParams.get('state'),
      invitationCode: 'ABCD-EFGH',
      returnTo: '/invitation?code=ABCD-EFGH',
    });
  });

  it('given an attempt that began, when taken, then answers it once and removes it', () => {
    // Arrange
    const { identity, storage } = setup();
    identity.begin({ nonce: 'the-nonce', invitationCode: null, returnTo: '/sign-in' });

    // Act
    const first = identity.takeAttempt();
    const second = identity.takeAttempt();

    // Assert
    expect(first).toMatchObject({ nonce: 'the-nonce', invitationCode: null, returnTo: '/sign-in' });
    expect(second).toBeNull();
    expect(storage.items.has(GOOGLE_ATTEMPT_KEY)).toBe(false);
  });

  it('given an attempt to close the account, when taken, then it keeps its purpose', () => {
    // Arrange
    const { identity } = setup();
    identity.begin({ nonce: 'the-nonce', invitationCode: null, returnTo: '/account/close', purpose: 'close-account' });

    // Act
    const taken = identity.takeAttempt();

    // Assert
    expect(taken).toMatchObject({ nonce: 'the-nonce', returnTo: '/account/close', purpose: 'close-account' });
  });

  it.each([
    ['not JSON', '{'],
    ['not an attempt', '{"nonce":"n"}'],
    [
      'an attempt for something unknown',
      '{"nonce":"n","state":"s","invitationCode":null,"returnTo":"/sign-in","purpose":"delete-everything"}',
    ],
    ['a return route elsewhere', '{"nonce":"n","state":"s","invitationCode":null,"returnTo":"https://example.net"}'],
  ])('given %s in the storage, when taken, then there is no attempt', (_why, stored) => {
    // Arrange
    const { identity, storage } = setup();
    storage.setItem(GOOGLE_ATTEMPT_KEY, stored);

    // Act
    const attempt = identity.takeAttempt();

    // Assert
    expect(attempt).toBeNull();
    expect(storage.items.has(GOOGLE_ATTEMPT_KEY)).toBe(false);
  });
});
