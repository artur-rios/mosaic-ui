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
        On the hosted Mosaic service only, plans are paid through Moneta, the owner&apos;s own billing system, and
        Stripe, which processes the card payments for the owner. Your card number goes to Stripe alone: neither Moneta
        nor Mosaic&apos;s server receives it. Moneta keeps your name, email address and billing country, your CPF or
        CNPJ when you give one, your card&apos;s brand and last four digits, and your bills, payments and receipts, to
        bill you; Stripe keeps what it needs to charge your card. Mosaic&apos;s server keeps only your
        subscription&apos;s plan, period, status and dates, and Moneta&apos;s identifiers for it. A server that takes no
        payments keeps none of this.
      </li>
      <li>You can close your account at any time; your data on the server is then deleted.</li>
    </ul>
  );
}
