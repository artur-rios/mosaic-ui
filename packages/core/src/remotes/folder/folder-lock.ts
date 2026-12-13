import { toHex } from '../../encoding';
import { MosaicError } from '../../errors';
import { systemClock, type Clock } from '../../platform/clock';
import type { VaultStore } from '../../storage/vault-store';

// The short lock of a folder remote (UC-56 step 3, AF-02, FR-SY-24): every write to the folder takes it, so a check of
// an item's current revision and the write it allows are one step for every program sharing the folder. The lock is a
// file created exclusively, naming its holder and when it was taken. A lock older than 30 seconds was left by a program
// that stopped: the next writer removes it, under a second file that keeps two writers from removing a lock taken
// meanwhile, and takes it. A writer never waits longer than a minute for a lock that is not stale: it gives up, and the
// change waits for the next sync.

/** Where the lock is, and the file that guards its removal. */
export const LOCK_FILE = 'vault/lock';
export const LOCK_BREAK_FILE = 'vault/lock.break';

/** A lock older than this was left behind (AF-02). */
export const LOCK_STALE_MS = 30_000;

/** How long a writer waits, in all, for a lock held by another program before it gives up on the write. */
export const LOCK_GIVE_UP_MS = 60_000;

const FORMAT = 1;

/** The folder remote's lock is held by another program, and was not left behind: the write waits for the next sync. */
export class FolderLockedError extends MosaicError {
  constructor(readonly holder: string) {
    super('remote-folder-locked', `The remote folder is locked by ${holder}: what waits goes at the next sync.`);
  }
}

/** Who takes the lock, as the other programs read it. */
export interface LockHolder {
  /** The device, by its identifier in the vault; null before it has one. */
  deviceId: string | null;
  /** The program: "the Mosaic app", "the Mosaic CLI". */
  program: string;
}

interface LockFile {
  holder: string;
  program: string;
  nonce: string;
  takenAt: number;
}

export interface FolderLockOptions {
  clock?: Clock;
  /** Waits between attempts; tests pass one that moves a fake clock. */
  wait?: (ms: number) => Promise<void>;
  holder?: () => Promise<LockHolder>;
}

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function parse(bytes: Uint8Array): LockFile | null {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<LockFile> & { format?: unknown };
    if (
      value.format === FORMAT &&
      typeof value.holder === 'string' &&
      typeof value.program === 'string' &&
      typeof value.nonce === 'string' &&
      typeof value.takenAt === 'number'
    ) {
      return { holder: value.holder, program: value.program, nonce: value.nonce, takenAt: value.takenAt };
    }
  } catch {
    // Being written, or not a lock this version reads: held, as old as the file.
  }
  return null;
}

/** The lock as found: its bytes, what they say, and when it was taken. */
interface Found {
  bytes: Uint8Array;
  lock: LockFile | null;
  takenAt: number;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The lock of the folder `files` reaches. */
export class FolderLock {
  private readonly clock: Clock;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(
    private readonly files: VaultStore,
    private readonly options: FolderLockOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.wait = options.wait ?? defaultWait;
  }

  /**
   * Runs `work` holding the lock, and releases it after. FolderLockedError when another program held it, not stale, for
   * the whole minute; nothing of `work` ran then. A store that cannot create a file exclusively runs it unlocked.
   */
  async hold<T>(work: () => Promise<T>): Promise<T> {
    if (this.files.create === undefined) {
      return work();
    }
    const nonce = await this.take();
    try {
      return await work();
    } finally {
      await this.release(nonce).catch(() => undefined);
    }
  }

  private async take(): Promise<string> {
    const holder = (await this.options.holder?.()) ?? { deviceId: null, program: 'a Mosaic program' };
    const started = this.clock.now().getTime();
    let delay = 20;
    for (;;) {
      const nonce = toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
      const lock: LockFile & { format: number } = {
        format: FORMAT,
        holder: holder.deviceId ?? 'unknown',
        program: holder.program,
        nonce,
        takenAt: this.clock.now().getTime(),
      };
      if (await this.files.create?.(LOCK_FILE, new TextEncoder().encode(JSON.stringify(lock)))) {
        return nonce;
      }
      const found = await this.found();
      if (found === null) {
        continue;
      }
      const now = this.clock.now().getTime();
      if (now - found.takenAt > LOCK_STALE_MS) {
        await this.breakStale(found);
        continue;
      }
      if (now - started >= LOCK_GIVE_UP_MS) {
        throw new FolderLockedError(found.lock?.program ?? 'another Mosaic program');
      }
      await this.wait(delay);
      delay = Math.min(delay * 2, 500);
    }
  }

  /** The lock as it is now; null when it went meanwhile. */
  private async found(): Promise<Found | null> {
    const entry = await this.files.stat(LOCK_FILE);
    if (entry === null) {
      return null;
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.files.read(LOCK_FILE);
    } catch {
      return null;
    }
    const lock = parse(bytes);
    return { bytes, lock, takenAt: lock?.takenAt ?? entry.modifiedAt.getTime() };
  }

  /**
   * Removes a lock left behind (AF-02), once: under the break file, only while it is still the one found, so a lock
   * another program took meanwhile stays. A break file itself left behind is removed once stale.
   */
  private async breakStale(seen: Found): Promise<void> {
    const marker = new TextEncoder().encode(String(this.clock.now().getTime()));
    if (!(await this.files.create?.(LOCK_BREAK_FILE, marker))) {
      const other = await this.files.stat(LOCK_BREAK_FILE);
      if (other !== null && this.clock.now().getTime() - other.modifiedAt.getTime() > LOCK_STALE_MS) {
        await this.files.delete(LOCK_BREAK_FILE);
      } else {
        await this.wait(20);
      }
      return;
    }
    try {
      const now = await this.found();
      if (now !== null && sameBytes(now.bytes, seen.bytes)) {
        await this.files.delete(LOCK_FILE);
      }
    } finally {
      await this.files.delete(LOCK_BREAK_FILE);
    }
  }

  /** Releases the lock when it is still this program's: one broken as stale meanwhile is another's now. */
  private async release(nonce: string): Promise<void> {
    const found = await this.found();
    if (found?.lock?.nonce === nonce) {
      await this.files.delete(LOCK_FILE);
    }
  }
}
