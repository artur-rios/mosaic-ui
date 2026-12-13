import { expect, type BrowserContext, type Page } from '@playwright/test';

// The question a browser that never opened the app answers first (UC-54): where to keep the data. Every journey's
// device keeps it through the server the app is served with, the address the web version shows, so each journey starts
// as before; choose-where-to-keep-the-data.spec.ts follows the question itself.

export const FIRST_OPEN_QUESTION = 'Where should Mosaic keep your data?';

/** The browser contexts whose app was answered already: each is a device, asked once. */
const answered = new WeakSet<BrowserContext>();

/** The path and query of `url`, as the app's routes read them. */
function routeOf(url: URL): string {
  return `${url.pathname}${url.search}`;
}

/**
 * Opens the app at `path`, as `page.goto` does. On a browser context that never opened it, the question shows first,
 * always, and is answered with the server; the app then opens where it leads, the sign-in from the home, and is opened
 * at `path` again when that is elsewhere. Each step waits for what it leads to, so the start is the same on every run.
 */
export async function openApp(page: Page, path: string): Promise<void> {
  await page.goto(path);
  const context = page.context();
  if (answered.has(context)) {
    return;
  }
  answered.add(context);
  const target = routeOf(new URL(path, page.url()));
  const landing = target === '/' ? '/sign-in' : target;
  await expect(page.getByRole('heading', { name: FIRST_OPEN_QUESTION, level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: 'A Mosaic server' }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL((url) => routeOf(url) === landing);
  await expect(page.getByRole('heading', { name: FIRST_OPEN_QUESTION })).toHaveCount(0);
  await expect(page.locator('header.shell-header')).toBeVisible();
  if (landing !== target) {
    await page.goto(path);
  }
}
