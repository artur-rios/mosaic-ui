import { useLocation } from 'react-router';

import type { UnlockReason } from './VaultSetupScreen';

function isUnlockReason(state: unknown): state is UnlockReason {
  return typeof state === 'object' && state !== null && 'reason' in state;
}

/**
 * Where signing in leads when the account has a vault (UC-02 step 4), and where creating one leads when another device
 * created it meanwhile (UC-09 AF-03): this device is signed in, and unlocking the vault comes with UC-10.
 */
export function UnlockVaultScreen() {
  const { state } = useLocation() as { state: unknown };
  const reason = isUnlockReason(state) ? state.reason : null;
  return (
    <section>
      <h1>You are signed in</h1>
      {reason === 'exists' ? (
        <p role="status">Another device created this account&apos;s vault meanwhile: unlock it with its passphrase.</p>
      ) : null}
      {reason === 'not-kept' ? (
        <p role="status">
          The vault was created, but this device could not keep its keys: unlock it with its passphrase.
        </p>
      ) : null}
      <p>This device is signed in. Unlocking your vault is not available in this version yet.</p>
    </section>
  );
}
