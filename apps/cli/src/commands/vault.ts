import {
  DeviceSessionStore,
  LocalDeviceStore,
  MosaicError,
  NotSignedInError,
  VaultKeyStore,
  VaultSecretWrongError,
  VaultUnlock,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { keptFolder, openFolder } from './folder';
import { inboxOnUnlocking } from './project';
import { deviceSessionsIn } from './session';

/** `mosaic vault unlock`'s options, as commander parses them. */
export interface UnlockVaultOptions {
  /** Read the passphrase from standard input, so it never shows in the process list or the shell's history. */
  passphraseStdin?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic vault unlock --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface UnlockVaultReport {
  unlocked: true;
  /** Whether this CLI already held the vault's keys, so no passphrase was needed (FR-VK-08). */
  alreadyUnlocked: boolean;
}

/** How many passphrases a person may type before the command gives up. */
const PASSPHRASE_ATTEMPTS = 3;

type Warn = (code: string, message: string) => void;

/** The passphrase did not open the vault (UC-10 AF-01), said with the way in that remains: the recovery key. */
class PassphraseWrongError extends MosaicError {
  constructor(error: VaultSecretWrongError) {
    super(
      error.code,
      'This passphrase does not open the vault. If you forgot it, recover the vault with its recovery key: `mosaic vault recover`.',
      { cause: error },
    );
  }
}

/** Standard input holds the passphrase; one line break at its end is the shell's, not the passphrase's. */
function passphraseFrom(stdin: string): string {
  return stdin.replace(/\r?\n$/u, '');
}

/**
 * `mosaic vault unlock` (UC-10, UC-70 step 2): joins the vault of the account this CLI is signed in to as a full device,
 * with the vault passphrase. The envelopes and the content keys come from the server, are opened here, and the keys go
 * into the keychain or the opted-in key file beside the device's own; the server never sees the passphrase (FR-VK-14).
 * The passphrase is asked without echo, again after a wrong one, or read from standard input with --passphrase-stdin;
 * it is never an argument and never kept. A CLI that already holds the keys is unlocked without asking (FR-VK-08).
 */
export async function unlockVault(
  services: Services,
  options: UnlockVaultOptions,
  warn: Warn,
): Promise<UnlockVaultReport> {
  const unlock = await unlocking(services, warn);
  if (await unlock.holdsKeys()) {
    return { unlocked: true, alreadyUnlocked: true };
  }

  const { terminal } = services;
  if (options.passphraseStdin === true) {
    await attempt(unlock, passphraseFrom(await terminal.readStdin()));
    await inboxOnUnlocking(services, warn);
    return { unlocked: true, alreadyUnlocked: false };
  }
  if (!options.input || !terminal.interactive) {
    throw new UsageError('The vault passphrase is missing: pass it on standard input with --passphrase-stdin.');
  }
  for (let tries = 1; ; tries += 1) {
    const passphrase = await terminal.ask('Vault passphrase: ', { hidden: true });
    try {
      await attempt(unlock, passphrase);
      await inboxOnUnlocking(services, warn);
      return { unlocked: true, alreadyUnlocked: false };
    } catch (error) {
      if (!(error instanceof PassphraseWrongError) || tries >= PASSPHRASE_ATTEMPTS) {
        throw error;
      }
      warn(error.code, 'This passphrase does not open the vault. Try again.');
    }
  }
}

/**
 * The vault's unlocking: from the server this CLI is signed in to, or from the folder it syncs through (UC-56 step 5),
 * as the device it names itself, which adds itself to the folder's device list at its first sync (UC-10 step 5).
 */
async function unlocking(services: Services, warn: Warn): Promise<VaultUnlock> {
  const folderPath = keptFolder(services.keeping);
  if (folderPath !== null) {
    const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
    const { remote } = openFolder(services, storage, folderPath);
    return new VaultUnlock({
      remote: () => remote,
      keys: async () => {
        // The identifier this device names itself by in the folder, made before its keys are kept.
        await new LocalDeviceStore(storage).ensure();
        return new VaultKeyStore(storage);
      },
    });
  }
  const { sessions: anonymous, vaultRemote } = services;
  if (anonymous === null || vaultRemote === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to unlock the vault from: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  return new VaultUnlock({
    remote: () => vaultRemote(sessions),
    keys: () => Promise.resolve(new VaultKeyStore(storage)),
  });
}

async function attempt(unlock: VaultUnlock, passphrase: string): Promise<void> {
  if (passphrase === '') {
    throw new UsageError('The vault passphrase is empty.');
  }
  try {
    await unlock.unlock(passphrase);
  } catch (error) {
    throw error instanceof VaultSecretWrongError ? new PassphraseWrongError(error) : error;
  }
}

export function formatUnlockVault(report: UnlockVaultReport): string {
  return report.alreadyUnlocked
    ? 'The vault is already unlocked on this device.'
    : "The vault is unlocked: this device keeps its keys, so it does not ask for the passphrase again.\nSyncing the vault's items is not available in this version yet.";
}
