/**
 * The privacy notice shown before registration (FR-AC-16), in the app itself so the installed apps show it offline
 * too. The account screen links it once there is one. It says only what the requirements fix (NFR-07, F-01); the
 * owner's full notice replaces it, and the public page's, before the hosted service opens.
 */
export function PrivacyNotice() {
  return (
    <section className="privacy-notice" aria-labelledby="privacy-notice-heading">
      <h2 id="privacy-notice-heading">Privacy notice</h2>
      <ul>
        <li>Your name, email address and password are kept by the server's identity service, to sign you in.</li>
        <li>
          Your vault is encrypted on your devices before anything leaves them. The server sees only item identifiers,
          revision numbers, sizes, change times and your devices' names and public keys; never your contents.
        </li>
        <li>You can close your account at any time; your data on the server is then deleted.</li>
      </ul>
    </section>
  );
}
