/**
 * What the privacy notice says (FR-AC-16): one text, shown before registration (PrivacyNotice), on the app's privacy
 * screen and on the web host's public privacy page (FR-BL-13), so the three never differ. Placeholder text: it says only
 * what the requirements fix (NFR-07, F-01, FR-AC-14, §4.9); the owner's full notice replaces it before the hosted service
 * opens. The point on payments names the hosted service only: a server without payments keeps no subscription.
 */
export function PrivacyPoints() {
  return (
    <ul>
      <li>Your name, email address and password are kept by the server's identity service, to sign you in.</li>
      <li>
        Mosaic's server keeps a copy of your name and email address, refreshed each time you sign in, to show them on
        your account screen. It is deleted with your account.
      </li>
      <li>
        Each signed-in device keeps the account details it last received, to show them offline, until it signs out.
      </li>
      <li>
        Your vault is encrypted on your devices before anything leaves them. The server sees only item identifiers,
        revision numbers, sizes, change times and your devices' names and public keys; never your contents.
      </li>
      <li>
        On the hosted Mosaic service only, plans are paid through Paddle, which sells them as the merchant of record and
        keeps your payment details: Mosaic's server never receives them. It keeps only your subscription's plan, period,
        status and dates, and Paddle's identifiers for it. A server that takes no payments keeps none of this.
      </li>
      <li>You can close your account at any time; your data on the server is then deleted.</li>
    </ul>
  );
}
