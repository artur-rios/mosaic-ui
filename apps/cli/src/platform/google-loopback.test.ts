import { GoogleSignInCancelledError, GoogleSignInFailedError } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { authorizeThroughLoopback } from './google-loopback';

const GOOGLE = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=c&state=s';

describe('authorizeThroughLoopback', () => {
  it("given the person's browser is redirected back, when authorized, then the URL shown has the loopback redirect and the query is answered", async () => {
    // Arrange
    const shown: string[] = [];
    const pages: string[] = [];

    // Act
    const authorization = await authorizeThroughLoopback(GOOGLE, {
      show: (url) => {
        shown.push(url);
        const redirect = new URL(url).searchParams.get('redirect_uri') ?? '';
        void (async () => {
          const favicon = await fetch(`${redirect}favicon.ico`);
          pages.push(String(favicon.status));
          const page = await fetch(`${redirect}?state=s&code=4%2F0Abc`);
          pages.push(await page.text());
        })();
      },
      timeoutMs: 5_000,
    });

    // Assert
    const redirectUri = new URL(shown[0] ?? '').searchParams.get('redirect_uri');
    expect(shown[0]?.startsWith(`${GOOGLE}&redirect_uri=`)).toBe(true);
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/u);
    expect(authorization).toEqual({ redirectUri, query: 'state=s&code=4%2F0Abc' });
    await expect.poll(() => pages.length).toBe(2);
    expect(pages[0]).toBe('404');
    expect(pages[1]).toContain('go back to the terminal');
  });

  it('given the person never comes back, when the deadline passes, then the sign-in was cancelled and the port is closed', async () => {
    // Arrange
    let redirect = '';

    // Act
    const error = await authorizeThroughLoopback(GOOGLE, {
      show: (url) => {
        redirect = new URL(url).searchParams.get('redirect_uri') ?? '';
      },
      timeoutMs: 100,
    }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInCancelledError);
    await expect(fetch(redirect)).rejects.toThrow();
  });

  it('given a page that is not Google, when authorized, then it is refused before anything listens', async () => {
    // Act
    const error = await authorizeThroughLoopback('https://example.net/?a=b', {
      show: () => undefined,
      timeoutMs: 100,
    }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInFailedError);
  });
});
