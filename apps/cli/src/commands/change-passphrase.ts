import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  MosaicError,
  NotSignedInError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  VaultKeyStore,
  VaultPassphraseChange,
  VaultSecretWrongError,
  type Argon2idLimits,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { deviceSessionsIn } from './session';

/** `mosaic vault change-passphrase`'s options, as commander parses them. */
export interface ChangePassphraseOptions {
  /** Read both passphrases from standard input, one per line, so they never show in the process list or a history. */
  passphraseStdin?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
  /** The new envelope's Argon2id limits: libsodium's moderate ones unless a test passes lighter ones. No option sets it. */
  limits?: Argon2idLimits;
}

/** `mosaic vault change-passphrase --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface ChangePassphraseReport {
  changed: true;
}

/** How many times a person may type the new passphrase twice before the command gives up. */
const NEW_PASSPHRASE_ATTEMPTS = 3;

const WARNING =
  'If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.';

type Warn = (code: string, message: string) => void;

/** This CLI holds no vault key: only an unlocked full device changes the passphrase. */
class CliVaultLockedError extends MosaicError {
  constructor() {
    super('vault-locked', 'This CLI does not hold the vault key: unlock the vault with `mosaic vault unlock` first.');
  }
}

/** The current passphrase does not open the vault's passphrase envelope (UC-12 AF-01). */
class CurrentPassphraseWrongError extends MosaicError {
  constructor(error: VaultSecretWrongError) {
    super(error.code, 'This is not the current vault passphrase. Nothing changed.', { cause: error });
  }
}

/** The server cannot be reached (AF-03), said with what it means here: nothing changed. */
class ChangeOfflineError extends MosaicError {
  constructor(error: RemoteUnavailableError | RemoteTimeoutError) {
    super(
      error.code,
      'Changing the vault passphrase needs the server, which cannot be reached right now. Nothing changed.',
      { cause: error },
    );
  }
}

/**
 * Standard input holds the current passphrase, then the new one, one per line; one line break at its end is the
 * shell's, not the passphrase's. The new one is not asked twice: a script has no typing to catch.
 */
function passphrasesFrom(stdin: string): { current: string; next: string } {
  const lines = stdin.replace(/\r?\n$/u, '').split(/\r?\n/u);
  if (lines.length !== 2) {
    throw new UsageError(
      'Standard input holds two lines with --passphrase-stdin: the current vault passphrase, then the new one.',
    );
  }
  const [current = '', next = ''] = lines;
  return { current, next };
}

/**
 * `mosaic vault change-passphrase` (UC-12): changes the vault passphrase of the account this CLI is signed in to, from
 * a CLI that holds the vault key. The current passphrase is checked by opening the passphrase envelope the server holds
 * now, the vault key is wrapped again with a key derived from the new one, and only the new envelope reaches the
 * server (FR-VK-14); every device keeps the keys it holds. The passphrases are asked without echo, the new one twice
 * and again when its entries differ or it is empty (AF-02), or read from standard input with --passphrase-stdin, the
 * current one then the new one; they are never arguments and never kept.
 */
export async function changePassphrase(
  services: Services,
  options: ChangePassphraseOptions,
  warn: Warn,
): Promise<ChangePassphraseReport> {
  const { sessions: anonymous, vaultRemote } = services;
  if (anonymous === null || vaultRemote === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to change the vault passphrase on: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  const keys = new VaultKeyStore(storage);
  if ((await keys.load()) === null) {
    if ((await new AgentKeyStore(storage).load()) !== null) {
      throw new AgentDeviceRefusedError('An agent device cannot change the vault passphrase. Use a full device.');
    }
    throw new CliVaultLockedError();
  }
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  const change = new VaultPassphraseChange({
    remote: () => vaultRemote(sessions),
    keys: () => Promise.resolve(keys),
    limits: options.limits,
  });

  const { terminal } = services;
  if (options.passphraseStdin === true) {
    const { current, next } = passphrasesFrom(await terminal.readStdin());
    await attempt(change, current, next, next);
    return { changed: true };
  }
  if (!options.input || !terminal.interactive) {
    throw new UsageError(
      'The vault passphrases are missing: pass the current one and the new one on standard input, one per line, with --passphrase-stdin.',
    );
  }
  const current = await terminal.ask('Current vault passphrase: ', { hidden: true });
  for (let tries = 1; ; tries += 1) {
    const next = await terminal.ask('New vault passphrase: ', { hidden: true });
    const repeated = await terminal.ask('Repeat the new vault passphrase: ', { hidden: true });
    try {
      await attempt(change, current, next, repeated);
      return { changed: true };
    } catch (error) {
      const retry =
        error instanceof PassphraseMismatchError
          ? 'The two new passphrases are not the same. Type the new one twice again.'
          : error instanceof PassphraseEmptyError
            ? 'Choose a new vault passphrase: it cannot be empty.'
            : null;
      if (retry === null || tries >= NEW_PASSPHRASE_ATTEMPTS) {
        throw error;
      }
      warn((error as MosaicError).code, retry);
    }
  }
}

async function attempt(change: VaultPassphraseChange, current: string, next: string, repeated: string): Promise<void> {
  try {
    await change.change(current, next, repeated);
  } catch (error) {
    if (error instanceof VaultSecretWrongError) {
      throw new CurrentPassphraseWrongError(error);
    }
    if (error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError) {
      throw new ChangeOfflineError(error);
    }
    throw error;
  }
}

export function formatChangePassphrase(): string {
  return `The vault passphrase changed on every device. Your devices keep their keys, so none of them asks for it: use the new passphrase to unlock the vault on a new device.\n${WARNING}`;
}
