import { DROPBOX_CALLBACK_PATH, KEEPING_SETTING } from '@mosaic/core';
import { FakeDropbox, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { createDropboxConnector, dropboxSetup, type DropboxPurpose } from '../platform/dropbox-connector';
import { UNLOCK_VAULT_PATH } from '../screens/SignInScreen';
import { VAULT_SETUP_PATH } from '../screens/paths';
import { returnFromDropbox } from './dropbox-return';

const ORIGIN = 'https://app.mosaic.example.com';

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

/** The web version left for Dropbox's page for `purpose`, and Dropbox redirected back with `query`. */
async function leftAndBack(purpose: DropboxPurpose, answer: (url: string, fake: FakeDropbox) => string) {
  const fake = new FakeDropbox();
  const storage = new MemorySecureStorage();
  const setup = dropboxSetup({ dropboxAppKey: fake.appKey, dropboxTestApiUrl: null }, fake.fetch, () =>
    Promise.resolve(storage),
  );
  const session = memoryStorage();
  const preferences = memoryStorage();
  const assign = vi.fn();
  void createDropboxConnector(setup, { kind: 'redirect', origin: ORIGIN, storage: session, assign })?.connect(purpose);
  await vi.waitFor(() => {
    expect(assign).toHaveBeenCalledOnce();
  });
  const search = answer(String(assign.mock.calls[0]?.[0]), fake);
  const back = await returnFromDropbox({ pathname: DROPBOX_CALLBACK_PATH, search, session, preferences, setup });
  return { back, preferences, fake };
}

function allowed(url: string, fake: FakeDropbox): string {
  const { code, state } = fake.authorizeUrl(url);
  return `?code=${code}&state=${state ?? ''}`;
}

describe('returnFromDropbox (UC-57 step 1, the web version)', () => {
  it('given the page opened elsewhere, when read, then there is no return from Dropbox', async () => {
    // Act
    const back = await returnFromDropbox({
      pathname: '/',
      search: '',
      session: memoryStorage(),
      preferences: memoryStorage(),
      setup: null,
    });

    // Assert
    expect(back).toBeNull();
  });

  it('given the first-open question and an empty app folder, when back, then Dropbox is kept and the vault is created next', async () => {
    // Act
    const { back, preferences } = await leftAndBack('first-open', allowed);

    // Assert
    expect(back).toEqual({ purpose: 'first-open', connected: true, problem: null, path: VAULT_SETUP_PATH });
    expect(preferences.getItem(KEEPING_SETTING)).toContain('dropbox');
  });

  it('given the first-open question and a vault in the app folder, when back, then the vault is joined next', async () => {
    // Act
    const { back } = await leftAndBack('first-open', (url, fake) => {
      const { code, state, accountId } = fake.authorizeUrl(url);
      fake.put(accountId, '/vault/envelopes', new TextEncoder().encode('{}'));
      return `?code=${code}&state=${state ?? ''}`;
    });

    // Assert
    expect(back?.path).toBe(UNLOCK_VAULT_PATH);
  });

  it.each<[DropboxPurpose, string]>([
    ['move', '/settings'],
    ['reconnect', '/settings'],
    ['follow', '/'],
  ])('given a connection for %s, when back, then the app opens at %s, connected', async (purpose, path) => {
    // Act
    const { back } = await leftAndBack(purpose, allowed);

    // Assert
    expect(back).toEqual({ purpose, connected: true, problem: null, path });
  });

  it('given the person denied access, when back, then the app opens where it was asked, not connected, saying why', async () => {
    // Act
    const { back, preferences } = await leftAndBack('first-open', (url) => {
      const state = new URL(url).searchParams.get('state') ?? '';
      return `?error=access_denied&state=${state}`;
    });

    // Assert
    expect(back).toMatchObject({ purpose: 'first-open', connected: false, path: '/' });
    expect(back?.problem).not.toBeNull();
    expect(preferences.getItem(KEEPING_SETTING)).toBeNull();
  });

  it('given the app folder cannot be read, when back from the first-open question, then it is not kept and says why', async () => {
    // Act
    const { back } = await leftAndBack('first-open', (url, fake) => {
      const answer = allowed(url, fake);
      // The exchange goes, then every request fails.
      fake.failRequests(20, 503, ['api', 'content']);
      return answer;
    });

    // Assert
    expect(back).toMatchObject({ purpose: 'first-open', connected: false, path: '/' });
  });
});
