// The routes the sign-in screens send a device on to, kept apart so the screens that share them do not import each
// other.

/** Where signing in starts (UC-02, UC-03). */
export const SIGN_IN_PATH = '/sign-in';

/** Where a registered or signed-in device without a vault goes next: creating the vault (UC-09). */
export const VAULT_SETUP_PATH = '/vault/new';

/** Where a signed-in device whose account has a vault goes next: unlocking it (UC-10). */
export const UNLOCK_VAULT_PATH = '/vault/unlock';
