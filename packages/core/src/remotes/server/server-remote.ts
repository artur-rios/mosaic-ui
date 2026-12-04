import { AgentDeviceRefusedError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import { toBase64 } from '../../encoding';
import { NotAvailableYetError } from '../../errors';
import { RemoteRefusedError, RemoteVaultExistsError } from '../errors';
import type {
  ChangeFeed,
  ItemRevision,
  NewVault,
  Remote,
  VaultEnvelope,
  VaultEnvelopes,
  WrappedContentKey,
} from '../remote';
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

function envelopeBody(envelope: VaultEnvelope) {
  return {
    wrappedKey: toBase64(envelope.wrappedKey),
    salt: toBase64(envelope.salt),
    opsLimit: envelope.opsLimit,
    memLimit: envelope.memLimit,
  };
}

function parseCreated(json: unknown): void {
  const created = (json as { data?: { created?: unknown } | null } | null)?.data?.created;
  if (created !== true) {
    throw new TypeError('The answer does not say the vault was created.');
  }
}

function notYet<T>(feature: string, useCase: string): Promise<T> {
  return Promise.reject(new NotAvailableYetError(feature, useCase));
}

/**
 * The remote of a Mosaic server (System Requirements Document §5), over the ServerClient's HTTP plumbing. Its
 * endpoints are defined, on both sides, by the use cases that use them: until then each operation fails naming its
 * use case, rather than guessing at a contract the server does not have yet: `about` (`GET /api/about`), and
 * creating the vault (`POST /api/vault`, UC-09), today.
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

  /**
   * `POST /api/vault` (UC-09 step 4): the server keeps the envelopes and the content keys per account, as sent, and
   * refuses a second vault with 409, which is RemoteVaultExistsError (AF-03), and an agent device with 403, which is
   * AgentDeviceRefusedError. Only wrapped keys travel: the body holds
   * nothing the server could read.
   */
  async createVault(vault: NewVault): Promise<void> {
    try {
      await this.client.request('POST', 'api/vault', {
        body: {
          passphraseEnvelope: envelopeBody(vault.envelopes.passphrase),
          recoveryEnvelope: envelopeBody(vault.envelopes.recovery),
          contentKeys: vault.contentKeys.map((key) => ({ id: key.keyId, wrappedKey: toBase64(key.wrappedKey) })),
        },
        parse: parseCreated,
      });
    } catch (error) {
      if (error instanceof RemoteRefusedError && error.status === 409) {
        throw new RemoteVaultExistsError();
      }
      if (
        error instanceof RemoteRefusedError &&
        error.status === 403 &&
        error.serverErrors.includes(SERVER_MESSAGES.agentDeviceCannotCreateVault)
      ) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotCreateVault);
      }
      throw error;
    }
  }

  getEnvelopes(): Promise<VaultEnvelopes | null> {
    return notYet("Reading the vault's envelopes from a Mosaic server", 'UC-10');
  }

  putEnvelopes(): Promise<void> {
    return notYet("Replacing the vault's envelopes on a Mosaic server", 'UC-12');
  }

  listContentKeys(): Promise<WrappedContentKey[]> {
    return notYet("Reading the vault's content keys from a Mosaic server", 'UC-10');
  }

  putContentKey(): Promise<void> {
    return notYet("Adding a project's content key on a Mosaic server", 'UC-28');
  }

  deleteContentKey(): Promise<boolean> {
    return notYet('Retiring a replaced content key on a Mosaic server', 'UC-59');
  }
}
