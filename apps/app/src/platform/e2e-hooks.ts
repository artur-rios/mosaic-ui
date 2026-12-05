import type { SyncEngine, SyncStatus } from '@mosaic/core';

/** A note as the end-to-end journeys read it. */
export interface E2ENote {
  itemId: string;
  name: string;
  text: string;
  pending: boolean;
  revision: string | null;
}

/**
 * What the end-to-end journeys reach the vault's sync through, until the app has screens that make items (UC-18 on):
 * saving a note, reading the notes, syncing. Only a build made with `VITE_MOSAIC_E2E_HOOKS=true` loads this module, as
 * `window.__mosaicE2E`; the web image's and the installed apps' builds hold none of it.
 */
export interface E2EHooks {
  save(name: string, text: string, itemId?: string): Promise<string>;
  notes(): Promise<E2ENote[]>;
  sync(): Promise<SyncStatus>;
}

export function e2eHooks(engine: Pick<SyncEngine, 'save' | 'items' | 'sync'>): E2EHooks {
  return {
    save: async (name, text, itemId) =>
      (await engine.save({ itemId, kind: 'note', name, body: new TextEncoder().encode(text) })).itemId,
    notes: async () =>
      (await engine.items()).map((item) => ({
        itemId: item.itemId,
        name: item.name,
        text: new TextDecoder().decode(item.body),
        pending: item.pending,
        revision: item.revision,
      })),
    sync: async () => (await engine.sync()).state.status,
  };
}
