import { PrivacyPoints } from '../public-pages/PrivacyPoints';

/**
 * The privacy notice shown before registration (FR-AC-16), in the app itself so the installed apps show it offline too.
 * Its text is PrivacyPoints, the same as the privacy screen's and the public privacy page's.
 */
export function PrivacyNotice() {
  return (
    <section className="privacy-notice" aria-labelledby="privacy-notice-heading">
      <h2 id="privacy-notice-heading">Privacy notice</h2>
      <PrivacyPoints />
    </section>
  );
}
