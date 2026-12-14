import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  KeyReplacementHeldError,
  KeyReplacementPausedError,
  KeyReplacer,
  MosaicError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  VaultKeyStore,
  VaultSecretWrongError,
  type Argon2idLimits,
  type KeyReplacementProgress,
  type KeyReplacementResult,
  type PreparedKeyReplacement,
  type SecureStorage,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { requireSyncing } from './keeping';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/** How many times a person at a terminal may type the vault passphrase before the command gives up. */
const PASSPHRASE_ATTEMPTS = 3;

const WARNING =
  'If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.';

/**
 * What became of a key replacement (UC-59), in `mosaic keys replace --json` and `mosaic device remove --json`: kept
 * within a major version (NFR-24). `recoveryKey` is there only when the vault key was replaced with --yes, its one
 * showing (UC-09's convention); at a terminal it was shown before the replacement ran.
 */
export interface KeyReplacementReport {
  /**
   * none: nothing was due. replaced: the keys are replaced and the old ones retired. replaced-elsewhere: another device
   * replaced the vault key first, and this one took its keys. retiring: another device's change still used an old key;
   * running it again retires it. paused: the remote could not be reached; what was done is kept, and running it again
   * goes on. passphrase-needed: the vault key is due, and no passphrase could be asked.
   */
  keyReplacement: 'none' | 'replaced' | 'replaced-elsewhere' | 'retiring' | 'paused' | 'passphrase-needed';
  /** Whether the vault key was replaced (a full device was removed), or only projects' keys. */
  vaultKey: boolean;
  /** The items re-encrypted with the new keys. */
  reEncrypted: number;
  recoveryKey?: string;
}

/** `mosaic keys replace`'s options, as commander parses them. */
export interface ReplaceKeysOptions {
  /** Read the vault passphrase from standard input, so it never shows in the process list or a history. */
  passphraseStdin?: boolean;
  /** Replace the vault key without asking whether the new recovery key was saved: it is in the result. */
  yes?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
  /** The new envelopes' Argon2id limits: libsodium's moderate ones unless a test passes lighter ones. */
  limits?: Argon2idLimits;
}

/** The person did not say they saved the new recovery key (UC-59 AF-03): nothing was kept or sent. */
export class KeyReplacementCancelledError extends MosaicError {
  constructor() {
    super(
      'key-replacement-cancelled',
      'Nothing was replaced: the keys stay due. Replace them with `mosaic keys replace` when you can save the new recovery key.',
    );
  }
}

/** The passphrase did not open the vault: nothing was replaced. */
class ReplacementPassphraseWrongError extends MosaicError {
  constructor(error: VaultSecretWrongError) {
    super(error.code, 'This is not the vault passphrase. Nothing was replaced.', { cause: error });
  }
}

/** Only a full device holding the vault key replaces keys (UC-59 step 2). */
export async function requireFullDevice(storage: SecureStorage): Promise<void> {
  if ((await new VaultKeyStore(storage).load()) !== null) {
    return;
  }
  if ((await new AgentKeyStore(storage).load()) !== null) {
    throw new AgentDeviceRefusedError('An agent device does not replace keys. Use a full device.');
  }
  throw new MosaicError(
    'vault-locked',
    'This CLI does not hold the vault key: unlock the vault with `mosaic vault unlock` first.',
  );
}

/** The key replacement over this CLI's sync: its data folder, its keychain and its remote. */
export function keyReplacerOf(opened: OpenedSync, limits?: Argon2idLimits): KeyReplacer {
  return new KeyReplacer({
    remote: opened.remote,
    storage: () => Promise.resolve(opened.storage),
    keys: opened.contentKeys,
    sync: opened.engine,
    limits,
  });
}

/** Whether a passphrase can be had: on standard input, or asked at a terminal. */
export function canAskPassphrase(services: Services, options: ReplaceKeysOptions): boolean {
  return options.passphraseStdin === true || (options.input && services.terminal.interactive);
}

/**
 * Step 2: the vault passphrase, read from standard input or asked without echo (again when wrong, at a terminal), and
 * the new vault key made with it; nothing is kept or sent. Null when no passphrase can be had.
 */
export async function prepareReplacement(
  replacer: KeyReplacer,
  services: Services,
  options: ReplaceKeysOptions,
  warn: Warn,
): Promise<PreparedKeyReplacement | null> {
  if (options.passphraseStdin === true) {
    const passphrase = (await services.terminal.readStdin()).replace(/\r?\n$/u, '');
    return prepared(replacer, passphrase);
  }
  if (!canAskPassphrase(services, options)) {
    return null;
  }
  for (let tries = 1; ; tries += 1) {
    const passphrase = await services.terminal.ask('Vault passphrase: ', { hidden: true });
    try {
      return await prepared(replacer, passphrase);
    } catch (error) {
      if (!(error instanceof ReplacementPassphraseWrongError) || tries >= PASSPHRASE_ATTEMPTS) {
        throw error;
      }
      warn(error.code, 'This is not the vault passphrase. Type it again.');
    }
  }
}

async function prepared(replacer: KeyReplacer, passphrase: string): Promise<PreparedKeyReplacement> {
  try {
    return await replacer.prepare(passphrase);
  } catch (error) {
    throw error instanceof VaultSecretWrongError ? new ReplacementPassphraseWrongError(error) : error;
  }
}

/** Progress on standard error, every tenth of the items (step 4's "n of m"). */
function progressTo(warn: Warn): (progress: KeyReplacementProgress) => void {
  let told = -1;
  return ({ step, done, total }) => {
    if (step !== 're-encrypting') {
      return;
    }
    const tenth = total === 0 ? 10 : Math.floor((done * 10) / total);
    if (tenth !== told) {
      told = tenth;
      warn('key-replacement-progress', `Re-encrypted ${String(done)} of ${String(total)} items.`);
    }
  };
}

/** What a run of the replacement answered, as the report says it. */
function reportOf(result: KeyReplacementResult, recoveryKey?: string): KeyReplacementReport {
  switch (result.state) {
    case 'none':
      return { keyReplacement: 'none', vaultKey: false, reEncrypted: 0 };
    case 'replaced':
      return {
        keyReplacement: 'replaced',
        vaultKey: result.vaultKey,
        reEncrypted: result.reEncrypted,
        ...(result.vaultKey && recoveryKey !== undefined ? { recoveryKey } : {}),
      };
    case 'replaced-elsewhere':
      return { keyReplacement: 'replaced-elsewhere', vaultKey: true, reEncrypted: 0 };
    case 'retiring':
      return {
        keyReplacement: 'retiring',
        vaultKey: false,
        reEncrypted: 0,
        ...(recoveryKey === undefined ? {} : { recoveryKey }),
      };
    case 'passphrase-needed':
      return { keyReplacement: 'passphrase-needed', vaultKey: true, reEncrypted: 0 };
    case 'held':
      throw new KeyReplacementHeldError(result.claim);
  }
}

/**
 * Runs `work`, a replacement kept on this device: paused (AF-04), it is reported, with the recovery key it made, rather
 * than failed, so a script keeps the key that opens the vault once it goes on.
 */
async function running(
  work: () => Promise<KeyReplacementResult>,
  vaultKey: boolean,
  warn: Warn,
  recoveryKey?: string,
): Promise<KeyReplacementReport> {
  try {
    return reportOf(await work(), recoveryKey);
  } catch (error) {
    if (
      error instanceof KeyReplacementPausedError ||
      error instanceof RemoteUnavailableError ||
      error instanceof RemoteTimeoutError
    ) {
      warn(
        'key-replacement-paused',
        'The key replacement paused: the remote cannot be reached. Run `mosaic keys replace` to go on.',
      );
      return {
        keyReplacement: 'paused',
        vaultKey,
        reEncrypted: 0,
        ...(recoveryKey === undefined ? {} : { recoveryKey }),
      };
    }
    throw error;
  }
}

/**
 * Steps 2–5 once the new vault key is made: the new recovery key shown once and the person asked whether they saved
 * it, or with --yes put in the result; then the keys stored, the items re-encrypted and the old keys retired. Not saved
 * (AF-03), nothing is kept or sent.
 */
export async function carryOutReplacement(
  made: PreparedKeyReplacement,
  services: Services,
  options: ReplaceKeysOptions,
  warn: Warn,
): Promise<KeyReplacementReport> {
  const recoveryKey = made.recoveryKey;
  if (options.yes !== true) {
    if (!options.input || !services.terminal.interactive) {
      await made.discard();
      throw new UsageError(
        'Replacing the vault key makes a new recovery key, to save before anything changes. Pass --yes to replace it, and keep the recovery key the result shows.',
      );
    }
    const answer = await services.terminal.ask(
      `\nNew recovery key, shown once. Write it down and keep it safe:\n\n  ${recoveryKey}\n\n${WARNING}\n\nSaved it? Replace the keys now [y/N] `,
    );
    if (!/^y(es)?$/iu.test(answer.trim())) {
      await made.discard();
      throw new KeyReplacementCancelledError();
    }
    return running(() => made.confirm(progressTo(warn)), true, warn);
  }
  return running(() => made.confirm(progressTo(warn)), true, warn, recoveryKey);
}

/**
 * `mosaic keys replace` (UC-59): replaces the keys removed devices held that are due, on a full device: the vault key
 * with the passphrase, from the terminal or standard input (--passphrase-stdin), and a new recovery key; an agent
 * device's projects' keys without asking. A replacement this device started goes on from where it stopped (AF-01,
 * AF-04). Another device replacing them now is refused, naming it (exit 8).
 */
export async function replaceKeys(
  services: Services,
  options: ReplaceKeysOptions,
  warn: Warn,
): Promise<KeyReplacementReport> {
  requireSyncing(services, 'no other device holds its keys');
  const opened = await openSync(services, warn, 'replace keys', { syncFirst: false });
  try {
    await requireFullDevice(opened.storage);
    const replacer = keyReplacerOf(opened, options.limits);
    const status = await replacer.status();
    if (!status.pending) {
      return { keyReplacement: 'none', vaultKey: false, reEncrypted: 0 };
    }
    if (status.claim !== null) {
      throw new KeyReplacementHeldError(status.claim);
    }
    if (!status.needsPassphrase) {
      return await running(() => replacer.run(), status.keysDue?.vaultKey === true, warn);
    }
    const made = await prepareReplacement(replacer, services, options, warn);
    if (made === null) {
      throw new UsageError(
        'The vault key is due to be replaced, which needs the vault passphrase: pass it on standard input with --passphrase-stdin.',
      );
    }
    return await carryOutReplacement(made, services, options, warn);
  } finally {
    opened.close();
  }
}

/** What a replacement's report says, as text. */
export function keyReplacementText(report: KeyReplacementReport): string[] {
  const recovery =
    report.recoveryKey === undefined
      ? []
      : [
          '',
          'New recovery key, shown once. Write it down and keep it safe:',
          '',
          `  ${report.recoveryKey}`,
          '',
          WARNING,
        ];
  switch (report.keyReplacement) {
    case 'none':
      return ['No keys are due to be replaced.'];
    case 'replaced':
      return [
        report.vaultKey
          ? `The vault's keys are replaced, ${String(report.reEncrypted)} items re-encrypted: the removed device cannot open what changes from now on.`
          : `The projects' keys are replaced, ${String(report.reEncrypted)} items re-encrypted: the removed device cannot open what changes from now on.`,
        ...(report.vaultKey
          ? [
              'If the removed device may have known the vault passphrase, also change it with `mosaic vault change-passphrase`.',
            ]
          : []),
        ...recovery,
      ];
    case 'replaced-elsewhere':
      return ['Another device replaced the keys first. This CLI took the new ones.'];
    case 'retiring':
      return [
        "The keys are replaced, but another device's change still uses an old one: run `mosaic keys replace` again once it synced.",
        ...recovery,
      ];
    case 'paused':
      return [
        'The key replacement paused: the remote cannot be reached. What was done is kept; run `mosaic keys replace` to go on.',
        ...recovery,
      ];
    case 'passphrase-needed':
      return [
        "The vault's keys are due to be replaced: run `mosaic keys replace`, which asks for the vault passphrase.",
      ];
  }
}

export function formatReplaceKeys(report: KeyReplacementReport): string {
  return keyReplacementText(report).join('\n');
}
