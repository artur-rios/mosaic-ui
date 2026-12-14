import { systemClock, type Clock } from '../../platform/clock';
import { DriveRateLimitedError } from '../errors';
import { DropboxRouteError, type DropboxClient } from './dropbox-client';

// Learning of the other devices' changes in Dropbox (UC-57 step 4, FR-SY-25): a long poll on the app folder's cursor,
// which Dropbox answers as soon as anything in it changes, or after its timeout. On a change, the cursor is read on to
// where Dropbox stands, and then the device syncs; so a change that comes while it syncs is the next poll's. When
// Dropbox asks to back off (FR-SY-26, AF-02), nothing is asked of it again before that time has passed. When Dropbox
// cannot be reached, the poll is tried again later, each time a little later, up to a minute.

/** How long one long poll waits for a change, in seconds: Dropbox takes 30 to 480. */
export const LONGPOLL_TIMEOUT_SECONDS = 30;

const RETRY_FIRST_MS = 2_000;
const RETRY_MOST_MS = 60_000;

export interface DropboxWatchOptions {
  clock?: Clock;
  /** Waits; tests pass one that does not. */
  wait?: (ms: number) => Promise<void>;
  /** A long poll's timeout, in seconds. */
  timeoutSeconds?: number;
}

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Watches Mosaic's app folder: `onChange` runs each time Dropbox says something changed there. */
export function watchDropbox(
  client: DropboxClient,
  onChange: () => void,
  options: DropboxWatchOptions = {},
): () => void {
  const clock = options.clock ?? systemClock;
  const wait = options.wait ?? defaultWait;
  const timeout = options.timeoutSeconds ?? LONGPOLL_TIMEOUT_SECONDS;
  let running = true;
  // Read through a function: the stop below changes it while the loop awaits.
  const isRunning = () => running;
  // Ends the long poll under way when the watch stops, rather than leaving it to its timeout.
  const stopped = new AbortController();

  const latest = () =>
    client
      .call((dropbox) => dropbox.filesListFolderGetLatestCursor({ path: '', recursive: true }))
      .then((r) => r.cursor);

  /** Reads the cursor on to where Dropbox stands: the entries are the sync's to read. */
  const readOn = async (from: string): Promise<string> => {
    let cursor = from;
    for (;;) {
      const page = await client.call((dropbox) => dropbox.filesListFolderContinue({ cursor }));
      cursor = page.cursor;
      if (!page.has_more) {
        return cursor;
      }
    }
  };

  void (async () => {
    let cursor: string | null = null;
    let retry = RETRY_FIRST_MS;
    while (isRunning()) {
      try {
        cursor ??= await latest();
        const held: string = cursor;
        const answer = await client.call((dropbox) =>
          dropbox.filesListFolderLongpoll({ cursor: held, timeout }, { signal: stopped.signal }),
        );
        retry = RETRY_FIRST_MS;
        if (answer.changes) {
          cursor = await readOn(held);
          if (isRunning()) {
            onChange();
          }
        }
        if (typeof answer.backoff === 'number' && answer.backoff > 0) {
          const until = client.pause(answer.backoff);
          await wait(Math.max(0, until.getTime() - clock.now().getTime()));
        }
      } catch (error) {
        if (!isRunning()) {
          return;
        }
        if (error instanceof DropboxRouteError && error.summary.startsWith('reset')) {
          // The cursor no longer holds: read from where Dropbox stands, and sync what may have changed meanwhile.
          cursor = null;
          if (isRunning()) {
            onChange();
          }
          continue;
        }
        if (error instanceof DriveRateLimitedError) {
          await wait(Math.max(0, error.retryAt.getTime() - clock.now().getTime()));
          continue;
        }
        await wait(retry);
        retry = Math.min(retry * 2, RETRY_MOST_MS);
      }
    }
  })();

  return () => {
    running = false;
    stopped.abort();
  };
}
