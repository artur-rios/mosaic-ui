import {
  beginDropboxSignIn,
  DROPBOX_CALLBACK_PATH,
  DROPBOX_LOOPBACK_REDIRECT,
  disconnectDropbox,
  dropboxCodeOf,
  dropboxFetch,
  DropboxClient,
  DropboxFiles,
  DropboxNotConfiguredError,
  DropboxPortTakenError,
  DropboxSignInCancelledError,
  DropboxSignInFailedError,
  finishDropboxSignIn,
  SecureDropboxTokens,
  watchDropbox,
  type DropboxAttempt,
  type FetchLike,
  type SecureStorage,
} from '@mosaic/core';

import type { PreferenceStorage } from '../stores/theme-store';
import type { BuildConfig } from './build-config';

// Connecting Dropbox in the app (UC-57 step 1, FR-RM-03): each platform sends the person to Dropbox's page its own
// way, and the code Dropbox answers is exchanged for the tokens, which go into the device's secure storage:
//
//   the web version    the page leaves for Dropbox, which redirects it back to /dropbox/callback; the attempt (its PKCE
//                      verifier, its state, and what the connection is for) waits in the tab's session storage, which
//                      outlives the redirect and which no other tab sees
//   the installed apps Mosaic's `dropbox_authorize` command (src-tauri) opens Dropbox's page in the system browser and
//                      answers the query Dropbox redirects the loopback address to
//
// The tokens are kept where the device keeps its other secrets: the OS keychain in the installed apps, and, in the web
// version, its secure storage (IndexedDB, encrypted with a key the browser keeps unextractable), as its device keys.

/** What a connection is for, which the web version's return from Dropbox goes on with. */
export type DropboxPurpose = 'first-open' | 'reconnect' | 'move' | 'follow';

/** How the platform sends the person to Dropbox's page. */
export type DropboxAuthorization =
  /** The web version: the page goes to Dropbox, and comes back to DROPBOX_CALLBACK_PATH on `origin`. */
  | {
      kind: 'redirect';
      origin: string;
      /** The tab's session storage. */
      storage: PreferenceStorage & { removeItem(key: string): void };
      assign: (url: string) => void;
    }
  /**
   * The installed apps: answers the query Dropbox redirected the loopback address to, or rejects with the shell's code
   * (`timed-out`, `port-taken`, `invalid-url`, `failed`).
   */
  | { kind: 'prompt'; authorize: (url: string) => Promise<string> };

/** The attempt as the web version keeps it across the redirect. */
export const DROPBOX_ATTEMPT_KEY = 'mosaic.dropbox-sign-in';

/** Dropbox as this build and platform reach it: null when the build names no app key (VITE_DROPBOX_APP_KEY). */
export interface DropboxSetup {
  appKey: string;
  /** The SDK's fetch: the platform's, or, in a test build, one that reaches the suite's fake Dropbox. */
  fetch: FetchLike;
  tokens: SecureDropboxTokens;
}

export function dropboxSetup(
  buildConfig: Pick<BuildConfig, 'dropboxAppKey' | 'dropboxTestApiUrl'>,
  fetch: FetchLike | undefined,
  storage: () => Promise<SecureStorage>,
): DropboxSetup | null {
  if (buildConfig.dropboxAppKey === null) {
    return null;
  }
  const base: FetchLike = fetch ?? ((url, init) => globalThis.fetch(url, init));
  return {
    appKey: buildConfig.dropboxAppKey,
    fetch: dropboxFetch(base, buildConfig.dropboxTestApiUrl),
    tokens: new SecureDropboxTokens(storage),
  };
}

/** A client of the Dropbox account this device connected. */
export function dropboxClient(setup: DropboxSetup): DropboxClient {
  return new DropboxClient({ appKey: setup.appKey, tokens: setup.tokens, fetch: setup.fetch });
}

/**
 * What Mosaic's app folder holds once connected (UC-54 step 5): a vault, which this device joins (UC-10, UC-11), or
 * none yet, which it creates (UC-09).
 */
export async function dropboxContents(setup: DropboxSetup): Promise<'empty' | 'vault'> {
  return (await new DropboxFiles(dropboxClient(setup)).stat('vault/envelopes')) === null ? 'empty' : 'vault';
}

export interface DropboxConnector {
  readonly kind: 'redirect' | 'prompt';
  /**
   * Connects Dropbox for `purpose`: once the tokens are kept, on an installed app; the web version leaves for Dropbox's
   * page and never resolves. DropboxSignInCancelledError when the person cancelled or never came back,
   * DropboxPortTakenError when the installed app could not listen for the answer, DropboxSignInFailedError otherwise.
   */
  connect(purpose: DropboxPurpose): Promise<void>;
}

function shellError(code: unknown): Error {
  switch (code) {
    case 'timed-out':
      return new DropboxSignInCancelledError();
    case 'port-taken':
      return new DropboxPortTakenError();
    default:
      return new DropboxSignInFailedError();
  }
}

export function createDropboxConnector(
  setup: DropboxSetup | null,
  authorization: DropboxAuthorization | undefined,
): DropboxConnector | null {
  if (setup === null || authorization === undefined) {
    return null;
  }
  if (authorization.kind === 'redirect') {
    return {
      kind: 'redirect',
      async connect(purpose) {
        const { url, attempt } = await beginDropboxSignIn({
          appKey: setup.appKey,
          redirectUri: `${authorization.origin}${DROPBOX_CALLBACK_PATH}`,
        });
        authorization.storage.setItem(DROPBOX_ATTEMPT_KEY, JSON.stringify({ ...attempt, purpose }));
        authorization.assign(url);
        // The page is leaving for Dropbox.
        return new Promise<void>(() => undefined);
      },
    };
  }
  return {
    kind: 'prompt',
    async connect() {
      const { url, attempt } = await beginDropboxSignIn({
        appKey: setup.appKey,
        redirectUri: DROPBOX_LOOPBACK_REDIRECT,
      });
      // The shell adds the loopback address itself, as for Google: the page never names where the browser goes back to.
      const sent = new URL(url);
      sent.searchParams.delete('redirect_uri');
      let query: string;
      try {
        query = await authorization.authorize(sent.toString());
      } catch (error) {
        throw shellError(error);
      }
      const code = dropboxCodeOf(query, attempt);
      await finishDropboxSignIn({ appKey: setup.appKey, fetch: setup.fetch, attempt, code, tokens: setup.tokens });
    },
  };
}

function readAttempt(text: string | null): (DropboxAttempt & { purpose: DropboxPurpose }) | null {
  if (text === null) {
    return null;
  }
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    const { verifier, state, redirectUri, purpose } = value;
    if (
      typeof verifier === 'string' &&
      typeof state === 'string' &&
      typeof redirectUri === 'string' &&
      (purpose === 'first-open' || purpose === 'reconnect' || purpose === 'move' || purpose === 'follow')
    ) {
      return { verifier, state, redirectUri, purpose };
    }
  } catch {
    // Not an attempt this version made.
  }
  return null;
}

/**
 * The web version back from Dropbox's page at DROPBOX_CALLBACK_PATH (UC-57 step 1): the attempt kept before it left,
 * taken once, checked against Dropbox's answer in `query`, and the code exchanged for the tokens, kept in secure storage.
 * Answers what the connection was for; DropboxSignInCancelledError when the person denied access, and
 * DropboxSignInFailedError when there was no attempt or the answer could not be used.
 */
export async function completeDropboxRedirect({
  query,
  storage,
  setup,
}: {
  query: string;
  storage: PreferenceStorage & { removeItem(key: string): void };
  setup: DropboxSetup | null;
}): Promise<DropboxPurpose> {
  const attempt = readAttempt(storage.getItem(DROPBOX_ATTEMPT_KEY));
  storage.removeItem(DROPBOX_ATTEMPT_KEY);
  if (setup === null) {
    throw new DropboxNotConfiguredError();
  }
  if (attempt === null) {
    throw new DropboxSignInFailedError();
  }
  const code = dropboxCodeOf(query.replace(/^\?/u, ''), attempt);
  await finishDropboxSignIn({ appKey: setup.appKey, fetch: setup.fetch, attempt, code, tokens: setup.tokens });
  return attempt.purpose;
}

/** The purpose of the attempt waiting in `storage`, without taking it: what a cancelled return goes back to. */
export function waitingDropboxPurpose(storage: PreferenceStorage): DropboxPurpose | null {
  return readAttempt(storage.getItem(DROPBOX_ATTEMPT_KEY))?.purpose ?? null;
}

/**
 * Dropbox as the vault syncs through it (UC-57): the long poll of Mosaic's app folder, which tells sync of the other
 * devices' changes, and connecting and disconnecting this device (AF-03, AF-04). `client` is the one sync uses, so a
 * disconnect forgets the tokens it holds; null in a build without the app key.
 */
export class AppDropbox {
  constructor(
    private readonly setup: DropboxSetup | null,
    private readonly client: (() => DropboxClient) | null,
  ) {}

  /** Whether this build can reach Dropbox at all: it names an app key. */
  get configured(): boolean {
    return this.setup !== null;
  }

  /** Whether this device holds Dropbox's tokens: false once disconnected, or before it connected. */
  async connected(): Promise<boolean> {
    return this.setup !== null && (await this.setup.tokens.load().catch(() => null)) !== null;
  }

  /** Watches the app folder for the other devices' changes; answers what stops it. */
  watch(onChange: () => void): () => void {
    return this.client === null ? () => undefined : watchDropbox(this.client(), onChange);
  }

  /**
   * Disconnects this device (AF-04): the tokens are revoked when Dropbox can be reached, and removed from the device in
   * any case. Answers whether Dropbox revoked them. The vault stays here, unsynced, until Dropbox is connected again.
   */
  async disconnect(): Promise<boolean> {
    if (this.setup === null) {
      return false;
    }
    return disconnectDropbox(this.client?.() ?? dropboxClient(this.setup), this.setup.tokens);
  }
}
