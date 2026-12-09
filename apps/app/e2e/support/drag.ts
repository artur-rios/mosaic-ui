import { expect, type Locator } from '@playwright/test';

type DragOptions = Parameters<Locator['dragTo']>[1];

/** How many times a drag the page never received is made again before the journey fails. */
const ATTEMPTS = 5;

/** The drops the page has received, counted from the first drag of the page. */
function dropsOf(source: Locator): Promise<number> {
  return source.page().evaluate(() => {
    const counted = window as unknown as { mosaicDrops?: number };
    if (counted.mosaicDrops === undefined) {
      counted.mosaicDrops = 0;
      document.addEventListener(
        'drop',
        () => {
          counted.mosaicDrops = (counted.mosaicDrops ?? 0) + 1;
        },
        true,
      );
    }
    return counted.mosaicDrops;
  });
}

/**
 * Drags `source` onto `target`, as `Locator.dragTo` does, until the page receives the drop. Under load, Playwright's
 * native drag in Chromium sometimes never reaches the page (no dragstart, or no drop: the app is never asked to move
 * anything), and a journey failed on CI that way. Only a drag the page did not receive is made again: one it received
 * is never repeated, as a second drop could undo the first. What the drop changed is for the journey to assert.
 */
export async function dragOnto(source: Locator, target: Locator, options?: DragOptions): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const before = await dropsOf(source);
    await source.dragTo(target, options);
    try {
      await expect.poll(() => dropsOf(source), { timeout: 2_000 }).toBeGreaterThan(before);
      return;
    } catch (error) {
      if (attempt === ATTEMPTS) {
        throw new Error(`The page received no drop after ${String(ATTEMPTS)} drags.`, { cause: error });
      }
    }
  }
}
