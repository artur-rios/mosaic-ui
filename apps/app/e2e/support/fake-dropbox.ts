import type { Page } from '@playwright/test';

// What a journey through Dropbox (UC-57) needs of the suite's fake Dropbox (fake-dropbox-server.ts, started by the global
// setup): its address, compiled into the web app and the CLI's test bundle, an account of its own, and Dropbox's consent
// page, which the journeys stand in for so that nothing leaves the suite for dropbox.com.

/** The app key the suite's builds name, and the only one the fake accepts. */
export const E2E_DROPBOX_APP_KEY = 'mosaic-e2e-dropbox';

/** Where the fake answers: a fixed loopback port, because the address is compiled into the builds. */
export const DROPBOX_PORT = 4182;
export const DROPBOX_ORIGIN = `http://127.0.0.1:${DROPBOX_PORT}`;

async function control<T>(path: string, input: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`${DROPBOX_ORIGIN}/control/${path}`, { method: 'POST', body: JSON.stringify(input) });
  if (!response.ok) {
    throw new Error(`The fake Dropbox answered ${String(response.status)} to ${path}.`);
  }
  return (await response.json()) as T;
}

/** A new Dropbox account, its app folder empty. */
export async function newDropboxAccount(): Promise<string> {
  return (await control<{ accountId: string }>('account')).accountId;
}

/** Dropbox's consent page given the address Mosaic opened: `accountId` allows Mosaic; the code and state it answers. */
export function consentToDropbox(
  url: string,
  accountId: string,
): Promise<{ code: string; state: string | null; redirectUri: string | null }> {
  return control('authorize', { url, accountId });
}

/** The files in `accountId`'s app folder. */
export async function dropboxPaths(accountId: string): Promise<string[]> {
  return (await control<{ paths: string[] }>('paths', { accountId })).paths;
}

/** Whether Mosaic holds tokens Dropbox still honours for `accountId`. */
export async function dropboxTokensHeld(accountId: string): Promise<boolean> {
  return (await control<{ held: boolean }>('tokens', { accountId })).held;
}

/**
 * Stands in for Dropbox's consent page, which the web version navigates to: `accountId` allows Mosaic at once, and the
 * page goes back to the app's redirect address with the code and the state, as Dropbox does.
 */
export async function fakeDropboxConsent(page: Page, accountId: string): Promise<void> {
  await page.route('https://www.dropbox.com/oauth2/authorize**', async (route) => {
    const url = route.request().url();
    const { code, state, redirectUri } = await consentToDropbox(url, accountId);
    const back = new URL(redirectUri ?? '');
    back.searchParams.set('code', code);
    if (state !== null) {
      back.searchParams.set('state', state);
    }
    await route.fulfill({ status: 302, headers: { Location: back.toString() } });
  });
}
