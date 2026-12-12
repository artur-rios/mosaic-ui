import { loadSodium } from '../crypto/sodium';
import { uuidOf } from './inbox-keys';

// The vault's Pomodoro settings (UC-49, FR-PO-09) are one record per vault. Any full device may make it, the first time
// the User changes a setting there, and two devices doing so before they sync must make one record, not two: so its item
// identifier is derived, as the Inbox's are (inbox-keys.ts), and both devices make the same item, which merges as one
// record field by field. It is derived from the personal content key the record is encrypted with (FR-VK-15), which every
// full device holds and the server never does, so the identifier tells the server nothing.
//
// libsodium's crypto_kdf (BLAKE2b) under the context `MosPomS1`, subkey 1, fixed forever as the item it names is.
const CONTEXT = 'MosPomS1';
const SETTINGS_ID = 1;

/** The item identifier of the vault's Pomodoro settings, derived from its personal content key `personalKey`. */
export async function pomodoroSettingsId(personalKey: Uint8Array): Promise<string> {
  const sodium = await loadSodium();
  return uuidOf(sodium.crypto_kdf_derive_from_key(16, SETTINGS_ID, CONTEXT, personalKey));
}
