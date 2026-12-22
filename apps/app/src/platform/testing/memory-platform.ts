import { openNodeSqlite } from '@mosaic/core/node';
import { MemorySecureStorage, MemoryVaultStore, RecordingNotifier } from '@mosaic/core/testing';

import type { PlatformKind } from '../detect';
import type { PlatformAdapters } from '../services';

/**
 * A platform for tests: the core's in-memory fakes, and SQLite in memory through node:sqlite for the records, so
 * the migrations run for real.
 */
export function memoryPlatform(
  kind: PlatformKind = 'web',
  overrides: Partial<PlatformAdapters> = {},
): PlatformAdapters {
  return {
    kind,
    openSqlExecutor: () => Promise.resolve(openNodeSqlite(':memory:').executor),
    openVaultStore: () => Promise.resolve(new MemoryVaultStore()),
    openTrashStore: () => Promise.resolve(new MemoryVaultStore()),
    openSecureStorage: () => Promise.resolve(new MemorySecureStorage()),
    notifier: new RecordingNotifier(),
    ...overrides,
  };
}
