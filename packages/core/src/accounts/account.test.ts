import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { RemoteTimeoutError, RemoteUnauthorizedError, RemoteUnavailableError } from '../remotes/errors';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import {
  ACCOUNT_CACHE_KEY,
  AccountView,
  formatByteSize,
  parseAccount,
  RecordStoreAccountCache,
  type AccountCache,
  type AccountDetails,
  type CachedAccount,
} from './account';
import { AgentDeviceRefusedError, NotSignedInError, SessionEndedError } from './errors';

const accountId = '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const signedIn = () => Promise.resolve(accountId);

const details: AccountDetails = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  createdAt: '2026-12-01T09:30:00+00:00',
  plan: null,
  storage: { storedBytes: 1536, quotaBytes: null, itemBytes: 2097152 },
};

class MemoryAccountCache implements AccountCache {
  cached: CachedAccount | null = null;

  load() {
    return Promise.resolve(this.cached);
  }

  save(account: CachedAccount) {
    this.cached = account;
    return Promise.resolve();
  }

  clear() {
    this.cached = null;
    return Promise.resolve();
  }
}

describe('parseAccount', () => {
  it('given the server answer, when parsed, then keeps the name, email, creation date, plan and storage', () => {
    // Arrange
    const json = {
      data: {
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        createdAt: '2026-12-01T09:30:00+00:00',
        plan: { plan: 'SyncPlus', renewsAt: '2027-01-01T00:00:00+00:00' },
        storage: { storedBytes: 1536, quotaBytes: 10737418240, itemBytes: 209715200 },
      },
    };

    // Act
    const parsed = parseAccount(json);

    // Assert
    expect(parsed).toEqual({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      createdAt: '2026-12-01T09:30:00+00:00',
      plan: { plan: 'SyncPlus', renewsAt: '2027-01-01T00:00:00+00:00' },
      storage: { storedBytes: 1536, quotaBytes: 10737418240, itemBytes: 209715200 },
    });
  });

  it('given an account without a name or email yet, no plan section, no quota and no item limit, when parsed, then keeps them as none', () => {
    // Arrange
    const json = {
      data: {
        name: null,
        email: null,
        createdAt: '2026-12-01T09:30:00+00:00',
        plan: null,
        storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
      },
    };

    // Act
    const parsed = parseAccount(json);

    // Assert
    expect(parsed).toEqual({
      name: null,
      email: null,
      createdAt: '2026-12-01T09:30:00+00:00',
      plan: null,
      storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
    });
  });

  it('given a server that does not say the item limit yet, when parsed, then the item limit is not known', () => {
    // Act
    const parsed = parseAccount({ data: { ...details, storage: { storedBytes: 0, quotaBytes: 1024 } } });

    // Assert
    expect(parsed.storage).toEqual({ storedBytes: 0, quotaBytes: 1024, itemBytes: null });
  });

  it('given a plan section without a plan, when parsed, then the account has no plan on a server with plans', () => {
    // Act
    const parsed = parseAccount({ data: { ...details, plan: { plan: null, renewsAt: null } } });

    // Assert
    expect(parsed.plan).toEqual({ plan: null, renewsAt: null });
  });

  it.each([
    ['no data', {}],
    ['no creation date', { data: { ...details, createdAt: undefined } }],
    ['no storage', { data: { ...details, storage: undefined } }],
    ['stored bytes that are not a number', { data: { ...details, storage: { storedBytes: '1', quotaBytes: null } } }],
    ['a name that is not text', { data: { ...details, name: 42 } }],
    ['an unknown plan', { data: { ...details, plan: { plan: 'Gold', renewsAt: null } } }],
    ['an item limit that is not a count', { data: { ...details, storage: { storedBytes: 0, itemBytes: -1 } } }],
  ])('given an answer with %s, when parsed, then it is refused', (_, json) => {
    // Act
    const act = () => parseAccount(json);

    // Assert
    expect(act).toThrow(TypeError);
  });
});

describe('AccountView', () => {
  const now = new Date('2026-12-04T12:00:00Z');

  it('given the server answers, when the account is loaded, then shows the details as current and keeps them for later (UC-07 step 2)', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.resolve(details),
      cache,
      clock: new FakeClock(now),
    });

    // Act
    const reading = await view.load();

    // Assert
    expect(reading).toEqual({ details, fetchedAt: now.toISOString(), current: true });
    expect(cache.cached).toEqual({ accountId, details, fetchedAt: now.toISOString() });
  });

  it.each([new RemoteUnavailableError(), new RemoteTimeoutError()])(
    'given the device is offline (%s) and details were kept, when loaded, then shows them as possibly out of date (AF-01)',
    async (offline) => {
      // Arrange
      const cache = new MemoryAccountCache();
      cache.cached = { accountId, details, fetchedAt: '2026-12-03T08:00:00.000Z' };
      const view = new AccountView({
        accountId: signedIn,
        fetch: () => Promise.reject(offline),
        cache,
        clock: new FakeClock(now),
      });

      // Act
      const reading = await view.load();

      // Assert
      expect(reading).toEqual({ details, fetchedAt: '2026-12-03T08:00:00.000Z', current: false });
    },
  );

  it('given the device is offline and nothing was kept, when loaded, then fails as offline', async () => {
    // Arrange
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.reject(new RemoteUnavailableError()),
      cache: new MemoryAccountCache(),
    });

    // Act
    const act = view.load();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it.each([new RemoteUnauthorizedError(), new SessionEndedError(), new AgentDeviceRefusedError()])(
    'given the server refuses the device (%s), when loaded, then fails without showing what was kept',
    async (refusal) => {
      // Arrange
      const cache = new MemoryAccountCache();
      cache.cached = { accountId, details, fetchedAt: '2026-12-03T08:00:00.000Z' };
      const view = new AccountView({ accountId: signedIn, fetch: () => Promise.reject(refusal), cache });

      // Act
      const act = view.load();

      // Assert
      await expect(act).rejects.toBe(refusal);
    },
  );

  it("given the device is offline and the details kept are another account's, when loaded, then fails as offline", async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.cached = {
      accountId: '11111111-2222-4333-8444-555555555555',
      details,
      fetchedAt: '2026-12-03T08:00:00.000Z',
    };
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.reject(new RemoteUnavailableError()),
      cache,
    });

    // Act
    const act = view.load();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('given the device holds no session, when loaded, then fails as not signed in without asking the server', async () => {
    // Arrange
    let asked = false;
    const view = new AccountView({
      accountId: () => Promise.resolve(null),
      fetch: () => {
        asked = true;
        return Promise.resolve(details);
      },
      cache: new MemoryAccountCache(),
    });

    // Act
    const act = view.load();

    // Assert
    await expect(act).rejects.toBeInstanceOf(NotSignedInError);
    expect(asked).toBe(false);
  });

  it('given the device signed out while the details were on their way, when they arrive, then they are not kept (UC-06)', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    let current: string | null = accountId;
    const view = new AccountView({
      accountId: () => Promise.resolve(current),
      fetch: () => {
        current = null;
        return Promise.resolve(details);
      },
      cache,
    });

    // Act
    await view.load().catch(() => undefined);

    // Assert
    expect(cache.cached).toBeNull();
  });

  it('given the kept details cannot be saved, when loaded, then still shows the current ones', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.save = () => Promise.reject(new Error('disk full'));
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.resolve(details),
      cache,
      clock: new FakeClock(now),
    });

    // Act
    const reading = await view.load();

    // Assert
    expect(reading.current).toBe(true);
    expect(reading.details).toEqual(details);
  });

  it('given the kept details cannot be read while offline, when loaded, then fails as offline', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.load = () => Promise.reject(new Error('unreadable'));
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.reject(new RemoteUnavailableError()),
      cache,
    });

    // Act
    const act = view.load();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});

describe('AccountView.itemLimit', () => {
  const kept = (itemBytes: number | null, owner = accountId): CachedAccount => ({
    accountId: owner,
    details: { ...details, storage: { ...details.storage, itemBytes } },
    fetchedAt: '2026-12-03T08:00:00.000Z',
  });

  it('given the details were loaded, when the item limit is asked, then it is theirs, without asking the server again (UC-23 AF-01)', async () => {
    // Arrange
    let asked = 0;
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => {
        asked += 1;
        return Promise.resolve(details);
      },
      cache: new MemoryAccountCache(),
    });
    await view.load();

    // Act
    const limit = await view.itemLimit();

    // Assert
    expect(limit).toBe(2097152);
    expect(asked).toBe(1);
  });

  it('given the details are being loaded, when the item limit is asked, then it waits for them', async () => {
    // Arrange
    let answer: (value: AccountDetails) => void = () => undefined;
    const answered = new Promise<AccountDetails>((resolve) => {
      answer = resolve;
    });
    const view = new AccountView({ accountId: signedIn, fetch: () => answered, cache: new MemoryAccountCache() });
    const loading = view.load();

    // Act
    const asking = view.itemLimit();
    answer({ ...details, storage: { ...details.storage, itemBytes: 512 } });

    // Assert
    expect(await asking).toBe(512);
    await loading;
  });

  it('given nothing loaded here but details kept for the account, when the item limit is asked, then it is the kept one, without asking the server', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.cached = kept(1024);
    let asked = false;
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => {
        asked = true;
        return Promise.resolve(details);
      },
      cache,
    });

    // Act
    const limit = await view.itemLimit();

    // Assert
    expect(limit).toBe(1024);
    expect(asked).toBe(false);
  });

  it('given the device offline and details kept, when the details are loaded, then the item limit is the kept one', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.cached = kept(4096);
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.reject(new RemoteUnavailableError()),
      cache,
    });
    await view.load();

    // Act
    const limit = await view.itemLimit();

    // Assert
    expect(limit).toBe(4096);
  });

  it.each([
    ['nothing was kept', null],
    ["the details kept are another account's", kept(1024, '11111111-2222-4333-8444-555555555555')],
    ['the details kept say no limit', kept(null)],
  ])('given %s, when the item limit is asked, then it is not known', async (_, cached) => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.cached = cached;
    const view = new AccountView({ accountId: signedIn, fetch: () => Promise.resolve(details), cache });

    // Act
    const limit = await view.itemLimit();

    // Assert
    expect(limit).toBeNull();
  });

  it('given a load the server refused and nothing kept, when the item limit is asked, then it is not known', async () => {
    // Arrange
    const view = new AccountView({
      accountId: signedIn,
      fetch: () => Promise.reject(new SessionEndedError()),
      cache: new MemoryAccountCache(),
    });
    await view.load().catch(() => undefined);

    // Act
    const limit = await view.itemLimit();

    // Assert
    expect(limit).toBeNull();
  });

  it('given details loaded for an account the device has since left, when the item limit is asked, then it is not known', async () => {
    // Arrange
    let current: string | null = accountId;
    const view = new AccountView({
      accountId: () => Promise.resolve(current),
      fetch: () => Promise.resolve(details),
      cache: new MemoryAccountCache(),
    });
    await view.load();
    current = null;

    // Act
    const limit = await view.itemLimit();

    // Assert
    expect(limit).toBeNull();
  });

  it('given the session or the kept details cannot be read, when the item limit is asked, then it is not known', async () => {
    // Arrange
    const cache = new MemoryAccountCache();
    cache.load = () => Promise.reject(new Error('unreadable'));
    const unreadableCache = new AccountView({ accountId: signedIn, fetch: () => Promise.resolve(details), cache });
    const unreadableSession = new AccountView({
      accountId: () => Promise.reject(new Error('no keychain')),
      fetch: () => Promise.resolve(details),
      cache: new MemoryAccountCache(),
    });

    // Act
    const limits = await Promise.all([unreadableCache.itemLimit(), unreadableSession.itemLimit()]);

    // Assert
    expect(limits).toEqual([null, null]);
  });
});

describe('RecordStoreAccountCache', () => {
  let close: (() => void) | undefined;

  afterEach(() => {
    close?.();
  });

  async function store(): Promise<RecordStore> {
    const memory = await createMemoryRecordStore();
    close = memory.close;
    return memory.store;
  }

  it('given nothing kept, when loaded, then there is nothing', async () => {
    // Arrange
    const cache = new RecordStoreAccountCache(await store());

    // Act
    const cached = await cache.load();

    // Assert
    expect(cached).toBeNull();
  });

  it('given details saved twice, when loaded, then answers the last ones', async () => {
    // Arrange
    const cache = new RecordStoreAccountCache(await store());
    await cache.save({ accountId, details, fetchedAt: '2026-12-03T08:00:00.000Z' });
    const renamed = { ...details, name: 'Ada King' };
    await cache.save({ accountId, details: renamed, fetchedAt: '2026-12-04T08:00:00.000Z' });

    // Act
    const cached = await cache.load();

    // Assert
    expect(cached).toEqual({ accountId, details: renamed, fetchedAt: '2026-12-04T08:00:00.000Z' });
  });

  it('given details kept, when cleared, then nothing is left of them', async () => {
    // Arrange
    const records = await store();
    const cache = new RecordStoreAccountCache(records);
    await cache.save({ accountId, details, fetchedAt: '2026-12-03T08:00:00.000Z' });

    // Act
    await cache.clear();

    // Assert
    expect(await cache.load()).toBeNull();
  });

  it('given a kept value that is not an account, when loaded, then there is nothing', async () => {
    // Arrange
    const records = await store();
    const cache = new RecordStoreAccountCache(records);
    await cache.save({ accountId, details, fetchedAt: '2026-12-03T08:00:00.000Z' });
    await records.db.update(appSetting).set({ value: '{"broken":true}' }).where(eq(appSetting.key, ACCOUNT_CACHE_KEY));

    // Act
    const cached = await cache.load();

    // Assert
    expect(cached).toBeNull();
  });
});

describe('formatByteSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1536, '1.5 KB'],
    [1048576, '1 MB'],
    [1073741824, '1 GB'],
    [5368709120, '5 GB'],
    [107374182400, '100 GB'],
    [1099511627776, '1 TB'],
  ])('given %d bytes, when formatted, then reads %s', (bytes, text) => {
    // Act
    const formatted = formatByteSize(bytes);

    // Assert
    expect(formatted).toBe(text);
  });
});
