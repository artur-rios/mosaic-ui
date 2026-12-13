import type { RemoteChange, ScanReport } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createVaultScanStore, SCAN_DELAY_MS, type VaultScanSource } from './vault-scan-store';

function report(partial: Partial<ScanReport> = {}): ScanReport {
  return {
    status: 'done',
    folder: 'ready',
    files: 0,
    added: [],
    changed: [],
    moved: [],
    trashed: [],
    forgotten: [],
    folders: [],
    waiting: [],
    unreadable: [],
    ...partial,
  };
}

/** A scan whose runs the test ends when it wants, telling its listeners each report. */
class FakeScan implements VaultScanSource {
  readonly runs: ((answer: ScanReport) => void)[] = [];
  private readonly listeners = new Set<(changes: readonly RemoteChange[], report: ScanReport) => void>();
  readonly rebuild = vi.fn((onProgress?: (done: number, total: number) => void) => {
    onProgress?.(1, 2);
    onProgress?.(2, 2);
    return Promise.resolve(report({ files: 2 }));
  });

  scan(): Promise<ScanReport> {
    return new Promise((resolve) => {
      this.runs.push((answer) => {
        for (const listener of this.listeners) {
          listener([], answer);
        }
        resolve(answer);
      });
    });
  }

  onScanned(listener: (changes: readonly RemoteChange[], report: ScanReport) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createVaultScanStore (UC-17)', () => {
  it('given requests close together, when the delay passes, then one scan runs', async () => {
    // Arrange
    const scan = new FakeScan();
    const store = createVaultScanStore({ scan });

    // Act
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS / 2);
    store.getState().request();
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);

    // Assert
    expect(scan.runs).toHaveLength(1);
    expect(store.getState().scanning).toBe(true);
  });

  it('given a request while a scan runs, when it ends, then one more runs after it, never two at a time', async () => {
    // Arrange
    const scan = new FakeScan();
    const store = createVaultScanStore({ scan });
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);

    // Act
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);
    const whileRunning = scan.runs.length;
    scan.runs[0]?.(report());
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);

    // Assert
    expect(whileRunning).toBe(1);
    expect(scan.runs).toHaveLength(2);
  });

  it('given files that could not be read, when a scan ends, then they are listed, and leave the list once read (AF-02)', async () => {
    // Arrange
    const scan = new FakeScan();
    const store = createVaultScanStore({ scan });
    const since = new Date('2027-01-14T09:00:00Z');

    // Act
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);
    scan.runs[0]?.(report({ unreadable: [{ path: 'Locked.md', reason: 'permission', since }] }));
    await vi.advanceTimersByTimeAsync(0);
    const listed = store.getState().unreadable;
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);
    scan.runs[1]?.(report());
    await vi.advanceTimersByTimeAsync(0);

    // Assert
    expect(listed).toEqual([{ path: 'Locked.md', reason: 'permission', since }]);
    expect(store.getState()).toMatchObject({ unreadable: [], scanning: false });
  });

  it('given the vault folder gone, when a scan ends, then its state says so, and a locked vault changes nothing (AF-03)', async () => {
    // Arrange
    const scan = new FakeScan();
    const store = createVaultScanStore({ scan });

    // Act
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);
    scan.runs[0]?.(report({ status: 'unavailable', folder: 'no-permission' }));
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);
    scan.runs[1]?.(report({ status: 'locked' }));
    await vi.advanceTimersByTimeAsync(0);

    // Assert
    expect(store.getState().folder).toBe('no-permission');
  });

  it('given no scan, as in the browser, when asked, then nothing runs and it is not available', async () => {
    // Arrange
    const store = createVaultScanStore({ scan: null });

    // Act
    store.getState().request();
    await vi.advanceTimersByTimeAsync(SCAN_DELAY_MS);

    // Assert
    expect(store.getState()).toMatchObject({ available: false, canChoose: false, scanning: false });
  });

  it('given a rebuild asked for, when it runs, then its progress shows, then how many files it read (AF-01)', async () => {
    // Arrange
    const scan = new FakeScan();
    const store = createVaultScanStore({ scan });
    const seen: unknown[] = [];
    store.subscribe((state) => seen.push(state.rebuild));

    // Act
    await store.getState().rebuildIndex();

    // Assert
    expect(seen).toEqual([
      { status: 'running', done: 0, total: 0 },
      { status: 'running', done: 1, total: 2 },
      { status: 'running', done: 2, total: 2 },
      { status: 'done', files: 2, unreadable: 0 },
    ]);
  });

  it('given the browser, when a rebuild is asked for, then the note index is rebuilt from the files it holds', async () => {
    // Arrange
    const rebuildNoteIndex = vi.fn(() => Promise.resolve());
    const store = createVaultScanStore({ scan: null, rebuildNoteIndex });

    // Act
    await store.getState().rebuildIndex();

    // Assert
    expect(rebuildNoteIndex).toHaveBeenCalledOnce();
    expect(store.getState().rebuild).toEqual({ status: 'done', files: null, unreadable: 0 });
  });

  it('given a rebuild that fails, when it ends, then it says so', async () => {
    // Arrange
    const scan = new FakeScan();
    scan.rebuild.mockRejectedValueOnce(new Error('disk'));
    const store = createVaultScanStore({ scan });

    // Act
    await store.getState().rebuildIndex();

    // Assert
    expect(store.getState().rebuild).toEqual({ status: 'failed' });
  });

  it('given the folder chosen again, when chosen, then the app starts again on it; one that cannot be used says why (AF-03)', async () => {
    // Arrange
    const reload = vi.fn();
    const choose = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'unusable', folder: '/media/usb/Notes' })
      .mockResolvedValueOnce({ kind: 'cancelled' })
      .mockResolvedValueOnce({ kind: 'chosen', folder: '/home/ada/Notes' });
    const store = createVaultScanStore({ scan: new FakeScan(), folders: { choose }, reload });

    // Act
    await store.getState().chooseFolder();
    const problem = store.getState().chooseProblem;
    await store.getState().chooseFolder();
    const reloadsAfterCancel = reload.mock.calls.length;
    await store.getState().chooseFolder();

    // Assert
    expect(problem).toBe('Mosaic cannot read and write “/media/usb/Notes”: choose another.');
    expect(reloadsAfterCancel).toBe(0);
    expect(reload).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({ canChoose: true, chooseProblem: null });
  });
});
