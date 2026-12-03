import { NotAvailableYetError } from '../../errors';
import type { ChangeFeed, ItemRevision, Remote, VaultEnvelopes, WrappedContentKey } from '../remote';
import type { ServerClient } from './server-client';

export interface ServerAbout {
  version: string;
}

function parseAbout(json: unknown): ServerAbout {
  const version = (json as { version?: unknown } | null)?.version;
  if (typeof version !== 'string') {
    throw new TypeError('The answer has no version.');
  }
  return { version };
}

const SYNC = 'Syncing through a Mosaic server';
const KEYS = "Keeping the vault's keys on a Mosaic server";

function notYet<T>(feature: string, useCase: string): Promise<T> {
  return Promise.reject(new NotAvailableYetError(feature, useCase));
}

/**
 * The remote of a Mosaic server (System Requirements Document §5), over the ServerClient's HTTP plumbing. Its
 * endpoints are defined, on both sides, by the use cases that use them: until then each operation fails naming its
 * use case, rather than guessing at a contract the server does not have yet. `about` is the server's one endpoint
 * today (`GET /api/about`).
 */
export class ServerRemote implements Remote {
  readonly kind = 'server';

  constructor(private readonly client: ServerClient) {}

  about(): Promise<ServerAbout> {
    return this.client.request('GET', 'api/about', { authenticated: false, parse: parseAbout });
  }

  listChanges(): Promise<ChangeFeed> {
    return notYet(SYNC, 'UC-15');
  }

  getItem(): Promise<ItemRevision | null> {
    return notYet(SYNC, 'UC-15');
  }

  putItem(): Promise<string> {
    return notYet(SYNC, 'UC-15');
  }

  deleteItem(): Promise<boolean> {
    return notYet('Deleting an item permanently from a Mosaic server', 'UC-52');
  }

  getEnvelopes(): Promise<VaultEnvelopes | null> {
    return notYet(KEYS, 'UC-09');
  }

  putEnvelopes(): Promise<void> {
    return notYet(KEYS, 'UC-09');
  }

  listContentKeys(): Promise<WrappedContentKey[]> {
    return notYet(KEYS, 'UC-09');
  }

  putContentKey(): Promise<void> {
    return notYet(KEYS, 'UC-09');
  }

  deleteContentKey(): Promise<boolean> {
    return notYet('Retiring a replaced content key on a Mosaic server', 'UC-59');
  }
}
