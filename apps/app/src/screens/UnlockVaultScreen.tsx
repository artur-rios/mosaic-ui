/**
 * Where signing in leads when the account has a vault (UC-02 step 4): this device is signed in, and unlocking the
 * vault comes with UC-10.
 */
export function UnlockVaultScreen() {
  return (
    <section>
      <h1>You are signed in</h1>
      <p>This device is signed in. Unlocking your vault is not available in this version yet.</p>
    </section>
  );
}
