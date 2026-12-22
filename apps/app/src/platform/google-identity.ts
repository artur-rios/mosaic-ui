// How the app obtains a Google ID token for UC-03 on each platform, without any of Google's code in the page (NFR-19):
// the web version through Google's page and a redirect back to /sign-in/google, the Windows and Linux apps through the
// system browser and a loopback redirect, and the Android app through Credential Manager. Each attempt asks Google for
// a new token, bound to the attempt's nonce: the server accepts each token once.

/** The route Google redirects the web version back to, with the ID token in the fragment. */
export const GOOGLE_CALLBACK_PATH = '/sign-in/google';

/** A web sign-in waiting for Google's redirect: kept in the tab's session storage across it, removed when read. */
export interface GoogleAttempt {
  nonce: string;
  /** Ties Google's redirect to this attempt. */
  state: string;
  /** The invitation's code, when the person came through an invitation link (UC-03 step 2). */
  invitationCode: string | null;
  /** The route to go back to when the person cancels (AF-03): the sign-in screen or the invitation. */
  returnTo: string;
  /**
   * What the token is for: signing in when absent, or re-authenticating to close the account (UC-08), whose token goes
   * to the closure and never signs a device in.
   */
  purpose?: 'close-account';
}

export type GoogleIdentity =
  /**
   * The web version: begin() sends the page to Google, which comes back to GOOGLE_CALLBACK_PATH; takeAttempt() then
   * answers the attempt that began it, once.
   */
  | {
      kind: 'redirect';
      begin(attempt: Omit<GoogleAttempt, 'state'>): void;
      takeAttempt(): GoogleAttempt | null;
    }
  /**
   * The installed apps: the app waits while the person signs in to Google, then has the ID token. Throws
   * GoogleSignInCancelledError when the person cancelled or gave up, GoogleSignInFailedError when Google's answer
   * could not be used.
   */
  | { kind: 'prompt'; obtainIdToken(nonce: string): Promise<string> };

/** The Google OAuth clients the build names (Operations & Infrastructure Document §3); null when it names none. */
export interface GoogleClients {
  /** The web client: the web version's, and the Android app's server client. */
  webClientId: string | null;
  /** The desktop client of the Windows and Linux apps, and its secret, which Google does not treat as one. */
  desktopClientId: string | null;
  desktopClientSecret: string | null;
}
