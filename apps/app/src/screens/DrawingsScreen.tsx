import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { DrawingsState } from '../stores/drawings-store';

/** A drawing's path without its `.excalidraw`, as the list shows it. */
function shownPath(path: string): string {
  return path.replace(/\.excalidraw$/iu, '');
}

/**
 * The vault's drawings (UC-38, FR-TD-08: the Today dashboard links here), by path, each opening in the canvas. They
 * are made in the notes area, on a folder of the file tree (UC-26).
 */
export function DrawingsScreen({ store, onOpen }: { store: StoreApi<DrawingsState>; onOpen: (path: string) => void }) {
  const available = useStore(store, (state) => state.available);
  const drawings = useStore(store, (state) => state.drawings);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const load = useStore(store, (state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);

  let body;
  if (!available) {
    body = <p className="state-note">Drawings need a vault: sign in to a server and create or unlock it.</p>;
  } else if (loadProblem !== null) {
    body = (
      <p role="alert">
        {loadProblem.kind === 'locked'
          ? "The vault's keys are not on this device: unlock the vault to see its drawings."
          : 'The drawings cannot be read right now. Try again.'}
      </p>
    );
  } else if (drawings === null) {
    body = (
      <p role="status" className="state-note">
        Reading the drawings…
      </p>
    );
  } else if (drawings.length === 0) {
    body = <p className="state-note">No drawings yet: make one in the notes, with New drawing here on a folder.</p>;
  } else {
    body = (
      <ul className="drawings-list">
        {drawings.map((drawing) => (
          <li key={drawing.path}>
            <button
              type="button"
              onClick={() => {
                onOpen(drawing.path);
              }}
            >
              {shownPath(drawing.path)}
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section aria-labelledby="drawings-heading" className="drawings">
      <h1 id="drawings-heading">Drawings</h1>
      {body}
    </section>
  );
}
