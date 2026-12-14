import type { LocalItem, LocalItemState, SyncItems } from '../sync/sync-items';

function copy(item: LocalItem): LocalItem {
  return {
    ...item,
    body: item.body.slice(),
    trashedAt: item.trashedAt === null ? null : new Date(item.trashedAt),
    base:
      item.base === null
        ? null
        : {
            name: item.base.name,
            body: item.base.body.slice(),
            ...(item.base.trashedAt === undefined
              ? {}
              : { trashedAt: item.base.trashedAt === null ? null : new Date(item.base.trashedAt) }),
          },
    changedAt: new Date(item.changedAt),
    ...(item.revisedAt === undefined ? {} : { revisedAt: new Date(item.revisedAt) }),
  };
}

function byChange(a: LocalItem, b: LocalItem): number {
  return a.changedAt.getTime() - b.changedAt.getTime() || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
}

/**
 * Sync records in memory: SyncItems' fake, for the places that cannot open the device's SQLite, such as the
 * end-to-end suite's own devices, which run outside Vite.
 */
export class MemorySyncItems implements SyncItems {
  private readonly items = new Map<string, LocalItem>();
  private kept: string | null = null;

  get(itemId: string): Promise<LocalItem | null> {
    const item = this.items.get(itemId);
    return Promise.resolve(item === undefined ? null : copy(item));
  }

  all(): Promise<LocalItem[]> {
    return Promise.resolve([...this.items.values()].sort(byChange).map(copy));
  }

  async ofKind(kind: string): Promise<LocalItem[]> {
    return (await this.all()).filter((item) => item.kind === kind);
  }

  async states(): Promise<LocalItemState[]> {
    return (await this.all()).map(({ itemId, kind, name, revision, pending, rejection, failure }) => ({
      itemId,
      kind,
      name,
      revision,
      pending,
      rejection,
      failure,
    }));
  }

  async pending(): Promise<LocalItem[]> {
    return (await this.all()).filter((item) => item.pending);
  }

  async countPending(): Promise<number> {
    return (await this.pending()).length;
  }

  put(item: LocalItem): Promise<void> {
    this.items.set(item.itemId, copy(item));
    return Promise.resolve();
  }

  remove(itemId: string): Promise<void> {
    this.items.delete(itemId);
    return Promise.resolve();
  }

  cursor(): Promise<string | null> {
    return Promise.resolve(this.kept);
  }

  clearCursor(): Promise<void> {
    this.kept = null;
    return Promise.resolve();
  }

  saveCursor(cursor: string): Promise<void> {
    this.kept = cursor;
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.items.clear();
    this.kept = null;
    return Promise.resolve();
  }
}
