/**
 * Where Heimdall's invitation email leads (IR-18): `/invitation` on the web version, and the same route in the
 * installed apps through their deep links. Registering with the invitation comes with UC-01.
 */
export function InvitationScreen() {
  return (
    <section>
      <h1>You are invited to Mosaic</h1>
      <p>Registering with an invitation is not available in this version yet.</p>
    </section>
  );
}
