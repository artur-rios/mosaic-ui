/* eslint-disable @typescript-eslint/prefer-promise-reject-errors -- the shell rejects with the code it answers */
import {
  DROPBOX_CALLBACK_PATH,
  DropboxNotConfiguredError,
  DropboxPortTakenError,
  DropboxSignInCancelledError,
  DropboxSignInFailedError,
  type FetchLike,
} from '@mosaic/core';
import { FakeDropbox, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import {
  AppDropbox,
  completeDropboxRedirect,
  createDropboxConnector,
  DROPBOX_ATTEMPT_KEY,
  dropboxContents,
  dropboxSetup,
  waitingDropboxPurpose,
  type DropboxSetup,
} from './dropbox-connector';

const ORIGIN = 'https://app.mosaic.example.com';

function memorySession() {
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

function setupOver(fake: FakeDropbox): { setup: DropboxSetup; storage: MemorySecureStorage } {
  const storage = new MemorySecureStorage();
  const setup = dropboxSetup({ dropboxAppKey: fake.appKey, dropboxTestApiUrl: null }, fake.fetch, () =>
    Promise.resolve(storage),
  );
  if (setup === null) {
    throw new Error('The build names an app key.');
  }
  return { setup, storage };
}

describe('dropboxSetup', () => {
  it('given a build without the app key, when set up, then there is no Dropbox to connect', () => {
    // Act
    const setup = dropboxSetup({ dropboxAppKey: null, dropboxTestApiUrl: null }, undefined, () =>
      Promise.resolve(new MemorySecureStorage()),
    );

    // Assert
    expect(setup).toBeNull();
    expect(createDropboxConnector(setup, { kind: 'prompt', authorize: () => Promise.resolve('') })).toBeNull();
  });

  it("given a test build's fake Dropbox, when the API is reached, then it goes to the fake on this computer", async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}')));
    const setup = dropboxSetup({ dropboxAppKey: 'key', dropboxTestApiUrl: 'http://127.0.0.1:4180' }, fetch, () =>
      Promise.resolve(new MemorySecureStorage()),
    );

    // Act
    await setup?.fetch('https://api.dropboxapi.com/2/users/get_space_usage', { method: 'POST' });

    // Assert
    expect(fetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:4180/api/2/users/get_space_usage');
  });
});

describe('createDropboxConnector, the web version (UC-57 step 1)', () => {
  it('given the web version, when Dropbox is connected, then the attempt waits in the tab and the page goes to Dropbox with the callback address', async () => {
    // Arrange
    const { setup } = setupOver(new FakeDropbox());
    const session = memorySession();
    const assign = vi.fn();
    const connector = createDropboxConnector(setup, { kind: 'redirect', origin: ORIGIN, storage: session, assign });

    // Act
    void connector?.connect('move');
    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledOnce();
    });

    // Assert
    const url = new URL(String(assign.mock.calls[0]?.[0]));
    expect(url.origin).toBe('https://www.dropbox.com');
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}${DROPBOX_CALLBACK_PATH}`);
    expect(url.searchParams.get('token_access_type')).toBe('offline');
    expect(waitingDropboxPurpose(session)).toBe('move');
    expect(connector?.kind).toBe('redirect');
  });

  it("given Dropbox's redirect back, when completed, then the code is exchanged, the tokens kept and the attempt taken", async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const { setup, storage } = setupOver(fake);
    const session = memorySession();
    const assign = vi.fn();
    void createDropboxConnector(setup, { kind: 'redirect', origin: ORIGIN, storage: session, assign })?.connect(
      'first-open',
    );
    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledOnce();
    });
    const { code, state } = fake.authorizeUrl(String(assign.mock.calls[0]?.[0]), account);

    // Act
    const purpose = await completeDropboxRedirect({
      query: `?code=${code}&state=${state ?? ''}`,
      storage: session,
      setup,
    });

    // Assert
    expect(purpose).toBe('first-open');
    expect(session.items.has(DROPBOX_ATTEMPT_KEY)).toBe(false);
    expect(await new AppDropbox(setup, null).connected()).toBe(true);
    expect((await storage.get('mosaic.dropbox.tokens')) !== null).toBe(true);
    expect(await dropboxContents(setup)).toBe('empty');
  });

  it('given the person denied access, when the redirect is completed, then it reads as cancelled', async () => {
    // Arrange
    const { setup } = setupOver(new FakeDropbox());
    const session = memorySession();
    session.setItem(
      DROPBOX_ATTEMPT_KEY,
      JSON.stringify({ verifier: 'v', state: 's', redirectUri: `${ORIGIN}/dropbox/callback`, purpose: 'reconnect' }),
    );

    // Act
    const completing = completeDropboxRedirect({ query: 'error=access_denied&state=s', storage: session, setup });

    // Assert
    await expect(completing).rejects.toBeInstanceOf(DropboxSignInCancelledError);
  });

  it.each([null, 'not json', JSON.stringify({ verifier: 'v', state: 's', redirectUri: 'r', purpose: 'other' })])(
    'given no attempt of this version (%j), when the redirect is completed, then it failed',
    async (kept) => {
      // Arrange
      const { setup } = setupOver(new FakeDropbox());
      const session = memorySession();
      if (kept !== null) {
        session.setItem(DROPBOX_ATTEMPT_KEY, kept);
      }

      // Act
      const completing = completeDropboxRedirect({ query: 'code=c&state=s', storage: session, setup });

      // Assert
      await expect(completing).rejects.toBeInstanceOf(DropboxSignInFailedError);
      expect(waitingDropboxPurpose(session)).toBeNull();
    },
  );

  it('given a build without the app key, when the redirect is completed, then Dropbox is not configured', async () => {
    // Act
    const completing = completeDropboxRedirect({ query: 'code=c&state=s', storage: memorySession(), setup: null });

    // Assert
    await expect(completing).rejects.toBeInstanceOf(DropboxNotConfiguredError);
  });
});

describe('createDropboxConnector, the installed apps (UC-57 step 1)', () => {
  it.each([
    ['port-taken', DropboxPortTakenError],
    ['timed-out', DropboxSignInCancelledError],
    ['failed', DropboxSignInFailedError],
    ['invalid-url', DropboxSignInFailedError],
  ])('given the shell answers %s, when Dropbox is connected, then it reads as that error', async (code, expected) => {
    // Arrange
    const { setup } = setupOver(new FakeDropbox());
    const connector = createDropboxConnector(setup, {
      kind: 'prompt',
      authorize: () => Promise.reject(code),
    });

    // Act
    const connecting = connector?.connect('first-open');

    // Assert
    await expect(connecting).rejects.toBeInstanceOf(expected);
  });

  it('given the port is taken, when connecting fails, then the reason names the port', async () => {
    // Arrange
    const { setup } = setupOver(new FakeDropbox());
    const connector = createDropboxConnector(setup, {
      kind: 'prompt',
      authorize: () => Promise.reject('port-taken'),
    });

    // Act
    const error = await connector?.connect('first-open').catch((caught: unknown) => caught);

    // Assert
    expect((error as Error).message).toContain('127.0.0.1:53917');
  });
});

describe('AppDropbox', () => {
  it('given a build without the app key, when asked, then it is not configured, not connected, watches nothing and disconnects nothing', async () => {
    // Arrange
    const dropbox = new AppDropbox(null, null);

    // Act
    const stop = dropbox.watch(() => undefined);

    // Assert
    expect(dropbox.configured).toBe(false);
    expect(await dropbox.connected()).toBe(false);
    expect(await dropbox.disconnect()).toBe(false);
    stop();
  });

  it('given Dropbox unreachable, when disconnected, then the tokens go from the device all the same (AF-04)', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const { setup } = setupOver(fake);
    await setup.tokens.save(fake.issueTokens(account));
    fake.failRequests(5, 503);
    const dropbox = new AppDropbox(setup, null);

    // Act
    const revoked = await dropbox.disconnect();

    // Assert
    expect(revoked).toBe(false);
    expect(await dropbox.connected()).toBe(false);
  });
});
