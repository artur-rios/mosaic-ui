import { PrivacyNotice } from './PrivacyNotice';

/** The privacy notice on a page of its own, which the account screen links (FR-AC-16). */
export function PrivacyScreen() {
  return (
    <section>
      <h1>Privacy</h1>
      <PrivacyNotice />
    </section>
  );
}
