import type { Clock } from '../platform/clock';
import { DropboxClient, SecureDropboxTokens } from '../remotes/dropbox/dropbox-client';
import type { FakeDropbox } from './fake-dropbox';
import { MemorySecureStorage } from './memory-secure-storage';

/** A device connected to the fake Dropbox's account `accountId` (a new one when absent): its client and its storage. */
export async function fakeDropboxClient(
  fake: FakeDropbox,
  accountId?: string,
  options: { clock?: Clock; storage?: MemorySecureStorage } = {},
) {
  const storage = options.storage ?? new MemorySecureStorage();
  const tokens = new SecureDropboxTokens(() => Promise.resolve(storage));
  const issued = fake.issueTokens(accountId);
  await tokens.save(issued);
  const client = new DropboxClient({ appKey: fake.appKey, tokens, fetch: fake.fetch, clock: options.clock });
  return { client, tokens, storage, accountId: issued.accountId };
}
