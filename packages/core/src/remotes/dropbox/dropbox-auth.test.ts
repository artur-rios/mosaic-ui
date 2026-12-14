import { describe, expect, it } from 'vitest';

import { FakeDropbox } from '../../testing/fake-dropbox';
import { fakeDropboxClient } from '../../testing/fake-dropbox-client';
import { MemorySecureStorage } from '../../testing/memory-secure-storage';
import { RemoteUnavailableError } from '../errors';
import {
  beginDropboxSignIn,
  disconnectDropbox,
  DROPBOX_AUTHORIZE_URL,
  DROPBOX_LOOPBACK_REDIRECT,
  dropboxCodeOf,
  DropboxSignInCancelledError,
  DropboxSignInFailedError,
  finishDropboxSignIn,
} from './dropbox-auth';
import { DROPBOX_TOKENS_KEY, SecureDropboxTokens } from './dropbox-client';

function tokensIn(storage = new MemorySecureStorage()) {
  return { storage, tokens: new SecureDropboxTokens(() => Promise.resolve(storage)) };
}

describe('beginDropboxSignIn (step 1, FR-RM-03)', () => {
  it.each([
    ['the web version', 'https://mosaic.example/dropbox/callback'],
    ['the installed apps', DROPBOX_LOOPBACK_REDIRECT],
  ])(
    'given %s, when a sign-in begins, then Dropbox is asked for a code with PKCE, offline access and the app folder only',
    async (_client, redirectUri) => {
      // Act
      const { url, attempt } = await beginDropboxSignIn({ appKey: 'key', redirectUri });

      // Assert
      const parsed = new URL(url);
      expect(`${parsed.origin}${parsed.pathname}`).toBe(DROPBOX_AUTHORIZE_URL);
      expect(Object.fromEntries(parsed.searchParams)).toEqual({
        client_id: 'key',
        response_type: 'code',
        token_access_type: 'offline',
        scope: 'account_info.read files.content.read files.content.write files.metadata.read',
        code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u) as string,
        code_challenge_method: 'S256',
        redirect_uri: redirectUri,
        state: attempt.state,
      });
      expect(parsed.searchParams.has('client_secret')).toBe(false);
      expect(attempt.redirectUri).toBe(redirectUri);
    },
  );

  it('given the CLI, when a sign-in begins, then Dropbox is given no redirect, so it shows the code to copy', async () => {
    // Act
    const { url, attempt } = await beginDropboxSignIn({ appKey: 'key', redirectUri: null });

    // Assert
    const query = new URL(url).searchParams;
    expect(query.has('redirect_uri')).toBe(false);
    expect(query.has('state')).toBe(false);
    expect(attempt).toEqual({ verifier: expect.any(String) as string, state: null, redirectUri: null });
  });
});

describe('dropboxCodeOf', () => {
  const attempt = { verifier: 'v', state: 'the-state', redirectUri: DROPBOX_LOOPBACK_REDIRECT };

  it("given Dropbox's redirect with this attempt's state, when read, then answers the code", () => {
    // Act
    const code = dropboxCodeOf('code=abc&state=the-state', attempt);

    // Assert
    expect(code).toBe('abc');
  });

  it('given the person denied access, when read, then the sign-in is cancelled', () => {
    // Act
    const act = () => dropboxCodeOf('error=access_denied&state=the-state', attempt);

    // Assert
    expect(act).toThrow(DropboxSignInCancelledError);
  });

  it.each([['code=abc&state=another'], ['state=the-state'], ['error=server_error']])(
    'given %s, when read, then the sign-in failed',
    (query) => {
      // Act
      const act = () => dropboxCodeOf(query, attempt);

      // Assert
      expect(act).toThrow(DropboxSignInFailedError);
    },
  );
});

describe('finishDropboxSignIn', () => {
  it.each([
    ['the installed apps', DROPBOX_LOOPBACK_REDIRECT],
    ['the CLI', null],
  ])(
    "given %s and Dropbox's code, when exchanged, then the tokens are kept in secure storage only",
    async (_client, redirectUri) => {
      // Arrange
      const fake = new FakeDropbox();
      const { storage, tokens } = tokensIn();
      const { url, attempt } = await beginDropboxSignIn({ appKey: fake.appKey, redirectUri });
      const { code, accountId } = fake.authorizeUrl(url);

      // Act
      const kept = await finishDropboxSignIn({ appKey: fake.appKey, fetch: fake.fetch, attempt, code, tokens });

      // Assert
      expect(kept).toMatchObject({ accountId, refreshToken: expect.stringMatching(/^refresh-/u) as string });
      expect(JSON.parse((await storage.get(DROPBOX_TOKENS_KEY)) ?? 'null')).toEqual(kept);
    },
  );

  it('given a code answered to another attempt, when exchanged, then PKCE refuses it and nothing is kept', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { storage, tokens } = tokensIn();
    const mine = await beginDropboxSignIn({ appKey: fake.appKey, redirectUri: null });
    const theirs = await beginDropboxSignIn({ appKey: fake.appKey, redirectUri: null });
    const { code } = fake.authorizeUrl(theirs.url);

    // Act
    const act = finishDropboxSignIn({ appKey: fake.appKey, fetch: fake.fetch, attempt: mine.attempt, code, tokens });

    // Assert
    await expect(act).rejects.toThrow(DropboxSignInFailedError);
    expect(await storage.get(DROPBOX_TOKENS_KEY)).toBeNull();
  });

  it('given Dropbox unreachable, when exchanged, then it fails as unavailable', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { tokens } = tokensIn();
    const { url, attempt } = await beginDropboxSignIn({ appKey: fake.appKey, redirectUri: null });
    const { code } = fake.authorizeUrl(url);
    fake.failRequests(1, 503, ['oauth']);

    // Act
    const act = finishDropboxSignIn({ appKey: fake.appKey, fetch: fake.fetch, attempt, code, tokens });

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });
});

describe('disconnectDropbox (AF-04, FR-RM-07)', () => {
  it('given a connected device online, when it disconnects, then Dropbox revokes the tokens and the device keeps none', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { client, tokens, storage, accountId } = await fakeDropboxClient(fake);

    // Act
    const revoked = await disconnectDropbox(client, tokens);

    // Assert
    expect(revoked).toBe(true);
    expect(fake.hasTokens(accountId)).toBe(false);
    expect(await storage.get(DROPBOX_TOKENS_KEY)).toBeNull();
  });

  it('given a connected device offline, when it disconnects, then the device keeps no token all the same', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { client, tokens, storage } = await fakeDropboxClient(fake);
    fake.failRequests(5, 503);

    // Act
    const revoked = await disconnectDropbox(client, tokens);

    // Assert
    expect(revoked).toBe(false);
    expect(await storage.get(DROPBOX_TOKENS_KEY)).toBeNull();
  });
});
