/**
 * Where Heimdall's password-reset email leads (FR-AC-07, IR-18): `/reset-password` on the web version, and the
 * same route in the installed apps through their deep links. Choosing the new password comes with UC-04.
 */
export function ResetPasswordScreen() {
  return (
    <section>
      <h1>Reset your password</h1>
      <p>Choosing a new password is not available in this version yet.</p>
    </section>
  );
}
