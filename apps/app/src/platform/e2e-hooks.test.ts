import type { LocalItem, SyncEngine } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { e2eHooks } from './e2e-hooks';

const ITEM: LocalItem = {
  itemId: 'item-1',
  kind: 'note',
  contentKeyId: 'key',
  name: 'Groceries',
  body: new TextEncoder().encode('milk\n'),
  trashedAt: null,
  revision: '4',
  base: null,
  pending: false,
  changedAt: new Date('2026-12-05T10:00:00Z'),
  rejection: null,
  failure: null,
};

function fakeEngine() {
  return {
    save: vi.fn(() => Promise.resolve(ITEM)),
    items: vi.fn(() => Promise.resolve([ITEM])),
    sync: vi.fn(() => Promise.resolve({ state: { status: 'synced' } })),
  };
}

describe('e2eHooks', () => {
  it('given a note, when saved through the hooks, then the engine saves it as a note and answers its id', async () => {
    const engine = fakeEngine();

    const id = await e2eHooks(engine as unknown as SyncEngine).save('Groceries', 'milk\n', 'item-1');

    expect(id).toBe('item-1');
    expect(engine.save).toHaveBeenCalledWith({
      itemId: 'item-1',
      kind: 'note',
      name: 'Groceries',
      body: new TextEncoder().encode('milk\n'),
    });
  });

  it("given the engine's items, when listed through the hooks, then answers each note's text", async () => {
    const notes = await e2eHooks(fakeEngine() as unknown as SyncEngine).notes();

    expect(notes).toEqual([{ itemId: 'item-1', name: 'Groceries', text: 'milk\n', pending: false, revision: '4' }]);
  });

  it('given the hooks, when asked to sync, then the engine syncs and the status is answered', async () => {
    expect(await e2eHooks(fakeEngine() as unknown as SyncEngine).sync()).toBe('synced');
  });
});
