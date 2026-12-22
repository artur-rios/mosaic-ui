import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

/** The Google client the suite's app is built with (global-setup.ts). */
export const E2E_GOOGLE_CLIENT_ID = 'mosaic-e2e.apps.googleusercontent.com';

export interface GoogleAccount {
  /** The Google account's subject: the same subject is the same Google user to Heimdall. */
  sub: string;
  email: string;
  emailVerified?: boolean;
}

export function newGoogleAccount(prefix = 'ada'): GoogleAccount {
  const id = randomUUID();
  return { sub: id, email: `${prefix}.${id}@gmail.example.com` };
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A stand-in for the ID token Google issues: unsigned, as the fake Heimdall reads it (support/fake-heimdall.mjs). */
function idToken(account: GoogleAccount, nonce: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: 'https://accounts.google.com',
    aud: E2E_GOOGLE_CLIENT_ID,
    sub: account.sub,
    email: account.email,
    email_verified: account.emailVerified ?? true,
    nonce,
    iat: now,
    exp: now + 3600,
    jti: randomUUID(),
  };
  return `${base64url({ alg: 'RS256', kid: 'e2e', typ: 'JWT' })}.${base64url(payload)}.e2e-signature`;
}

const escape = (value: string) => value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;');

/**
 * Stands in for Google's sign-in page, which the web version navigates to (UC-03 step 1): it offers to continue as
 * `account`, redirecting back with a new ID token for the request's nonce and state, or to cancel, redirecting
 * back with access_denied. Nothing leaves the suite for Google.
 */
export async function fakeGoogle(page: Page, account: GoogleAccount): Promise<void> {
  await page.route('https://accounts.google.com/**', async (route) => {
    const request = new URL(route.request().url());
    const redirect = request.searchParams.get('redirect_uri') ?? '';
    const state = request.searchParams.get('state') ?? '';
    const nonce = request.searchParams.get('nonce') ?? '';
    const signedIn = `${redirect}#${new URLSearchParams({ state, id_token: idToken(account, nonce), authuser: '0' }).toString()}`;
    const cancelled = `${redirect}#${new URLSearchParams({ error: 'access_denied', state }).toString()}`;
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!DOCTYPE html><html lang="en"><head><title>Sign in - Google Accounts</title></head><body>
<h1>Choose an account</h1>
<a href="${escape(signedIn)}">Continue as ${escape(account.email)}</a>
<a href="${escape(cancelled)}">Cancel</a>
</body></html>`,
    });
  });
}
