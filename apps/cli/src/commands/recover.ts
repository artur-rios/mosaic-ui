import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  checkNewPassphrase,
  DeviceSessionStore,
  MosaicError,
  NotSignedInError,
  parseRecoveryKey,
  PassphraseEmptyError,
  PassphraseMismatchError,
  RecoveryKeyEmptyError,
  RecoveryKeyInvalidError,
  RemoteEnvelopeChangedError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  VaultKeyStore,
  VaultRecovery,
  VaultSecretWrongError,
  wipe,
  type Argon2idLimits,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { inboxOnUnlocking } from './project';
import { deviceSessionsIn } from './session';

/** `mosaic vault recover`'s options, as commander parses them. */
export interface RecoverVaultOptions {
  /**
   * Read the recovery key, then the new passphrase, from standard input, one per line, so they never show in the
   * process list or a history.
   */
  passphraseStdin?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
  /** The new envelope's Argon2id limits: libsodium's moderate ones unless a test passes lighter ones. No option sets it. */
  limits?: Argon2idLimits;
}

/** `mosaic vault recover --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface RecoverVaultReport {
  recovered: true;
}

/** How many times a person may type the recovery key, or the new passphrase twice, before the command gives up. */
const ATTEMPTS = 3;

const WARNING =
  'If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.';

type Warn = (code: string, message: string) => void;

/** The recovery key does not open the vault's recovery envelope (UC-13 AF-01). */
class RecoveryKeyWrongError extends MosaicError {
  constructor(error: VaultSecretWrongError) {
    super(
      error.code,
      'This recovery key does not open the vault. Nothing changed. Without the vault passphrase or its recovery key, the vault cannot be recovered, by you or by Mosaic.',
      { cause: error },
    );
  }
}

/** The server cannot be reached (AF-03), said with what it means here: nothing changed. */
class RecoveryOfflineError extends MosaicError {
  constructor(error: RemoteUnavailableError | RemoteTimeoutError) {
    super(error.code, 'Recovering the vault needs the server, which cannot be reached right now. Nothing changed.', {
      cause: error,
    });
  }
}

/** Another device replaced the passphrase envelope between this CLI's read and its write: nothing changed. */
class RecoveryRaceError extends MosaicError {
  constructor(error: RemoteEnvelopeChangedError) {
    super(
      error.code,
      'The vault passphrase was changed on another device meanwhile. Nothing changed: unlock the vault with the passphrase now current, or run `mosaic vault recover` again.',
      { cause: error },
    );
  }
}

/**
 * Standard input holds the recovery key, then the new passphrase, one per line; one line break at its end is the
 * shell's, not the passphrase's. The new one is not asked twice: a script has no typing to catch.
 */
function secretsFrom(stdin: string): { recoveryKey: string; next: string } {
  const lines = stdin.replace(/\r?\n$/u, '').split(/\r?\n/u);
  if (lines.length !== 2) {
    throw new UsageError(
      'Standard input holds two lines with --passphrase-stdin: the recovery key, then the new vault passphrase.',
    );
  }
  const [recoveryKey = '', next = ''] = lines;
  return { recoveryKey, next };
}

/** Whether `typed` can be a recovery key: RecoveryKeyEmptyError or RecoveryKeyInvalidError when not. */
function checkRecoveryKey(typed: string): void {
  if (typed.replace(/[\s-]+/gu, '') === '') {
    throw new RecoveryKeyEmptyError();
  }
  wipe(parseRecoveryKey(typed));
}

/**
 * `mosaic vault recover` (UC-13): recovers the vault of the account this CLI is signed in to when its passphrase is
 * forgotten. The recovery key opens the recovery envelope here, a new passphrase replaces the forgotten one on the server,
 * and the vault's keys go into the keychain or the opted-in key file, as `mosaic vault unlock` keeps them. Only the new
 * passphrase envelope reaches the server (FR-VK-14). The recovery key and the new passphrase twice are asked without
 * echo, each again when it cannot be one or the entries differ (AF-01, AF-02), or read from standard input with
 * --passphrase-stdin, the recovery key then the new passphrase, the same two-line convention as `mosaic vault
 * change-passphrase`; they are never arguments and never kept.
 */
export async function recoverVault(
  services: Services,
  options: RecoverVaultOptions,
  warn: Warn,
): Promise<RecoverVaultReport> {
  const { sessions: anonymous, vaultRemote } = services;
  if (anonymous === null || vaultRemote === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to recover the vault from: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  const keys = new VaultKeyStore(storage);
  if ((await keys.load()) === null && (await new AgentKeyStore(storage).load()) !== null) {
    throw new AgentDeviceRefusedError('An agent device cannot recover the vault. Use a full device.');
  }
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  const recovery = new VaultRecovery({
    remote: () => vaultRemote(sessions),
    keys: () => Promise.resolve(keys),
    limits: options.limits,
  });

  const { terminal } = services;
  if (options.passphraseStdin === true) {
    const { recoveryKey, next } = secretsFrom(await terminal.readStdin());
    await attempt(recovery, recoveryKey, next, next);
    await inboxOnUnlocking(services, warn);
    return { recovered: true };
  }
  if (!options.input || !terminal.interactive) {
    throw new UsageError(
      'The recovery key and the new vault passphrase are missing: pass them on standard input, one per line, with --passphrase-stdin.',
    );
  }
  const recoveryKey = await askRecoveryKey(services, warn);
  const { next, repeated } = await askNewPassphrase(services, warn);
  await attempt(recovery, recoveryKey, next, repeated);
  await inboxOnUnlocking(services, warn);
  return { recovered: true };
}

/** Step 1 at a terminal: the recovery key, asked again when it cannot be one, before any passphrase is asked. */
async function askRecoveryKey(services: Services, warn: Warn): Promise<string> {
  for (let tries = 1; ; tries += 1) {
    const typed = await services.terminal.ask('Recovery key: ', { hidden: true });
    try {
      checkRecoveryKey(typed);
      return typed;
    } catch (error) {
      if (!(error instanceof RecoveryKeyEmptyError || error instanceof RecoveryKeyInvalidError) || tries >= ATTEMPTS) {
        throw error;
      }
      warn(error.code, error instanceof RecoveryKeyEmptyError ? error.message : `${error.message} Type it again.`);
    }
  }
}

/** Step 3 at a terminal: the new passphrase twice, asked again when it is empty or its entries differ (AF-02). */
async function askNewPassphrase(services: Services, warn: Warn): Promise<{ next: string; repeated: string }> {
  for (let tries = 1; ; tries += 1) {
    const next = await services.terminal.ask('New vault passphrase: ', { hidden: true });
    const repeated = await services.terminal.ask('Repeat the new vault passphrase: ', { hidden: true });
    try {
      checkNewPassphrase(next, repeated);
      return { next, repeated };
    } catch (error) {
      const retry =
        error instanceof PassphraseMismatchError
          ? 'The two new passphrases are not the same. Type the new one twice again.'
          : error instanceof PassphraseEmptyError
            ? 'Choose a new vault passphrase: it cannot be empty.'
            : null;
      if (retry === null || tries >= ATTEMPTS) {
        throw error;
      }
      warn((error as MosaicError).code, retry);
    }
  }
}

async function attempt(recovery: VaultRecovery, recoveryKey: string, next: string, repeated: string): Promise<void> {
  try {
    await recovery.recover(recoveryKey, next, repeated);
  } catch (error) {
    if (error instanceof VaultSecretWrongError) {
      throw new RecoveryKeyWrongError(error);
    }
    if (error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError) {
      throw new RecoveryOfflineError(error);
    }
    if (error instanceof RemoteEnvelopeChangedError) {
      throw new RecoveryRaceError(error);
    }
    throw error;
  }
}

export function formatRecoverVault(): string {
  return [
    'The vault is recovered: this device keeps its keys, and the new passphrase unlocks the vault on a new device.',
    'Keep your recovery key safe: it did not change, and it still opens the vault if you forget the passphrase again.',
    WARNING,
  ].join('\n');
}
