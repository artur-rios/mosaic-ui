import { describe, expect, it } from 'vitest';

import { FakeClock } from '../../testing/fake-clock';
import { MemoryVaultStore } from '../../testing/memory-vault-store';
import { FolderLock, FolderLockedError, LOCK_BREAK_FILE, LOCK_FILE } from './folder-lock';

const START = new Date('2026-12-13T10:00:00Z');

function lockOf(clock: FakeClock, files: MemoryVaultStore, program = 'the Mosaic app') {
  return new FolderLock(files, {
    clock,
    wait: (ms) => {
      clock.advance(ms);
      return Promise.resolve();
    },
    holder: () => Promise.resolve({ deviceId: 'device-1', program }),
  });
}

function heldBy(program: string, takenAt: Date): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ format: 1, holder: 'device-2', program, nonce: 'theirs', takenAt: takenAt.getTime() }),
  );
}

describe('FolderLock', () => {
  it('given a free lock, when work is held under it, then the lock is there while it runs and gone after', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    let during: unknown = null;

    // Act
    const answer = await lockOf(clock, files).hold(async () => {
      during = JSON.parse(new TextDecoder().decode(await files.read(LOCK_FILE)));
      return 'done';
    });

    // Assert
    expect(answer).toBe('done');
    expect(during).toMatchObject({
      format: 1,
      holder: 'device-1',
      program: 'the Mosaic app',
      takenAt: START.getTime(),
    });
    expect(await files.stat(LOCK_FILE)).toBeNull();
  });

  it('given work that fails, when held, then the lock is released all the same', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);

    // Act
    const act = lockOf(clock, files).hold(() => Promise.reject(new Error('failed')));

    // Assert
    await expect(act).rejects.toThrow('failed');
    expect(await files.stat(LOCK_FILE)).toBeNull();
  });

  it('given a lock held by another program, when it is released within the wait, then the work runs after it', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', START), START);
    const order: string[] = [];
    const waiting = new FolderLock(files, {
      clock,
      wait: async (ms) => {
        clock.advance(ms);
        if (clock.now().getTime() - START.getTime() > 1000 && (await files.stat(LOCK_FILE)) !== null) {
          order.push('released by the CLI');
          await files.delete(LOCK_FILE);
        }
      },
    });

    // Act
    await waiting.hold(() => {
      order.push('work');
      return Promise.resolve();
    });

    // Assert
    expect(order).toEqual(['released by the CLI', 'work']);
  });

  it('given a lock left 31 seconds ago, when another writer comes, then it removes it and takes it (AF-02)', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', START), START);
    clock.advance(31_000);
    let ran = false;

    // Act
    await lockOf(clock, files).hold(() => {
      ran = true;
      return Promise.resolve();
    });

    // Assert
    expect(ran).toBe(true);
    expect(await files.stat(LOCK_FILE)).toBeNull();
    expect(await files.stat(LOCK_BREAK_FILE)).toBeNull();
  });

  it('given a lock 29 seconds old, when another writer comes, then it is not broken: the writer waits for it to go stale', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', START), START);
    clock.advance(29_000);
    let ranAt: number | null = null;

    // Act
    await lockOf(clock, files).hold(() => {
      ranAt = clock.now().getTime() - START.getTime();
      return Promise.resolve();
    });

    // Assert: it ran only once the lock was older than 30 seconds.
    expect(ranAt).toBeGreaterThan(30_000);
  });

  it('given a lock taken anew every time it goes stale, when a writer waits a minute, then it gives up naming the holder and runs nothing', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', START), START);
    const busy = new FolderLock(files, {
      clock,
      wait: (ms) => {
        clock.advance(ms);
        // The other program keeps taking the lock afresh.
        files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', clock.now()), clock.now());
        return Promise.resolve();
      },
    });
    let ran = false;

    // Act
    const act = busy.hold(() => {
      ran = true;
      return Promise.resolve();
    });

    // Assert
    await expect(act).rejects.toThrow(FolderLockedError);
    await expect(act).rejects.toThrow('The remote folder is locked by the Mosaic CLI');
    expect(ran).toBe(false);
    expect(clock.now().getTime() - START.getTime()).toBeGreaterThanOrEqual(60_000);
  });

  it('given a lock being written (unreadable yet), when it is fresh, then it is held, as old as its file', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    files.writeOutside(LOCK_FILE, new Uint8Array(), START);
    let ranAt: number | null = null;

    // Act
    await lockOf(clock, files).hold(() => {
      ranAt = clock.now().getTime() - START.getTime();
      return Promise.resolve();
    });

    // Assert
    expect(ranAt).toBeGreaterThan(30_000);
  });

  it('given its own lock broken as stale meanwhile and taken by another, when released, then the other one stays', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);

    // Act
    await lockOf(clock, files).hold(async () => {
      await files.delete(LOCK_FILE);
      files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', clock.now()));
    });

    // Assert
    expect(await files.stat(LOCK_FILE)).not.toBeNull();
  });

  it('given a break file left behind, when a stale lock is broken, then the stale break file goes too and the lock is taken', async () => {
    // Arrange
    const clock = new FakeClock(START);
    const files = new MemoryVaultStore(clock);
    files.writeOutside(LOCK_FILE, heldBy('the Mosaic CLI', START), START);
    files.writeOutside(LOCK_BREAK_FILE, new TextEncoder().encode('x'), START);
    clock.advance(40_000);
    let ran = false;

    // Act
    await lockOf(clock, files).hold(() => {
      ran = true;
      return Promise.resolve();
    });

    // Assert
    expect(ran).toBe(true);
    expect(await files.stat(LOCK_BREAK_FILE)).toBeNull();
  });
});
