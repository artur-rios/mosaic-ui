import { anyKeyDue, type KeysDue } from './devices';

/**
 * What became of the keys a removed device held (UC-14 step 4): none was due; they are due and their replacement is
 * deferred to a later version (UC-59), the remote keeping that they are due; or they were replaced.
 */
export type KeyReplacementOutcome = { state: 'none' } | { state: 'deferred'; keysDue: KeysDue } | { state: 'replaced' };

/**
 * The key replacement a device removal hands over to (UC-14 step 4, FR-VK-19, FR-VK-20): replacing the vault key and
 * re-encrypting what the removed device could read, which is UC-59's. The removal itself never waits on it: the
 * device is removed first, and the remote records which keys are due, so any full device can replace them later.
 */
export interface KeyReplacement {
  afterRemoval(keysDue: KeysDue): Promise<KeyReplacementOutcome>;
}

/**
 * Until UC-59 replaces keys, the replacement is deferred: the keys stay due on the remote, and the app and the CLI say
 * so honestly, offering to change the vault passphrase meanwhile (UC-12).
 */
export const deferredKeyReplacement: KeyReplacement = {
  afterRemoval: (keysDue) => Promise.resolve(anyKeyDue(keysDue) ? { state: 'deferred', keysDue } : { state: 'none' }),
};
