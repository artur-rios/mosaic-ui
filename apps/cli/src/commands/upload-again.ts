import { MoveNotPossibleError, NotSignedInError, storedSigningDevice } from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import type { Services } from '../services';
import { NoVaultError } from './keeping';
import { confirm, moverOf, requireFullDevice, stdinLines } from './move';
import { openSync } from './sync';

type Warn = (code: string, message: string) => void;

export interface UploadAgainOptions {
  /** Upload without asking to confirm; needed with --no-input or without a terminal. */
  yes?: boolean;
  /** Read the new vault passphrase from standard input. */
  passphraseStdin?: boolean;
  input: boolean;
}

export interface UploadAgainReport {
  /** The items uploaded. */
  items: number;
  /** The new recovery key, shown once: the old one stops working. */
  recoveryKey: string;
}

/**
 * What uploading the vault again does, said before anything is confirmed (UC-76): the old recovery key stops working, the
 * new one is shown once, and the other devices catch up by themselves.
 */
export const UPLOAD_AGAIN_WARNING = [
  'The vault goes up under the passphrase you choose now, with a new recovery key: the old recovery key stops working.',
  'The new recovery key is shown once, when the upload is done. Your other devices catch up by themselves at their next',
  'sync; agent devices are given their projects again from a full device (`mosaic device projects <id> --add`).',
].join('\n');

/**
 * `mosaic vault upload-again` (UC-76): once the server deleted the vault after its subscription ended, and a
 * subscription accepts uploads again, this full device uploads the vault it holds under a new passphrase and recovery
 * key, every item told as "n of m". The first device to upload wins; another's is refused (`vault-uploaded-elsewhere`)
 * and syncs with it.
 */
export async function uploadVaultAgain(
  services: Services,
  options: UploadAgainOptions,
  warn: Warn,
): Promise<UploadAgainReport> {
  const keeping = services.keeping;
  if (keeping === null) {
    throw new NoVaultError();
  }
  if (keeping.kind !== 'server') {
    throw new MoveNotPossibleError('This vault is not kept on a Mosaic server: there is nothing to upload again.');
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  await requireFullDevice(storage, 'upload the vault again');
  const ask = options.input && services.terminal.interactive;
  const { passphrase } = await stdinLines(services, { passphraseStdin: options.passphraseStdin });
  const opened = await openSync(services, warn, 'upload the vault again', { scan: true });
  try {
    const { sessions } = opened;
    const { vaultRemote } = services;
    const device = await storedSigningDevice(storage);
    if (sessions === null || vaultRemote === null || device === null) {
      throw new NotSignedInError();
    }
    const target = { remote: vaultRemote(sessions), device };
    const mover = moverOf(opened);
    // Refused before anything is asked: a vault the server holds, no subscription, or data that does not fit.
    const check = await mover.checkUploadAgain(target);
    let chosen = passphrase;
    let repeated = passphrase;
    if (chosen === undefined) {
      if (!ask) {
        throw new UsageError('The vault needs a new passphrase: pass it on standard input with --passphrase-stdin.');
      }
      warn('upload-again', UPLOAD_AGAIN_WARNING);
      chosen = await services.terminal.ask('New vault passphrase: ', { hidden: true });
      repeated = await services.terminal.ask('Repeat the new vault passphrase: ', { hidden: true });
    }
    const recoveryKey = await mover.prepareUploadAgain(chosen, repeated ?? '');
    await confirm(
      services,
      options.yes,
      options.input,
      `Upload the vault again, ${String(check.items)} items, to ${keeping.url}? The old recovery key stops working, and the new one is shown once.`,
    );
    let told = -1;
    const done = await mover.uploadAgain(target, ({ done: sent, total }) => {
      const step = total === 0 ? 10 : Math.floor((sent * 10) / total);
      if (step !== told) {
        told = step;
        warn('upload-progress', `${String(sent)} of ${String(total)} items on the server.`);
      }
    });
    return { items: done.items, recoveryKey };
  } finally {
    opened.close();
  }
}

export function formatUploadAgain(report: UploadAgainReport): string {
  return [
    `The vault is on the server again, ${String(report.items)} items. Your other devices catch up by themselves.`,
    '',
    'New recovery key, shown once. Write it down and keep it safe; the old one no longer works:',
    '',
    `  ${report.recoveryKey}`,
    '',
    'If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.',
  ].join('\n');
}
