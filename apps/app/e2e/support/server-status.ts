import type { Page } from '@playwright/test';

/** The home screen's line about the server. */
export function serverStatus(page: Page) {
  return page.getByRole('status', { name: 'Server' });
}
