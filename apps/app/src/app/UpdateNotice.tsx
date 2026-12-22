import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { UpdateState, UpdateStatus } from '../stores/update-store';

function describe(status: Exclude<UpdateStatus, { state: 'idle' }>): string {
  switch (status.state) {
    case 'available':
      return `Mosaic ${status.version} is available.`;
    case 'installing':
      return `Installing Mosaic ${status.version}…`;
    case 'installed':
      return `Restart Mosaic to use version ${status.version}.`;
    case 'failed':
      return `Mosaic ${status.version} could not be installed.`;
  }
}

/** Offers a newer release of the installed app, when the updater found one. */
export function UpdateNotice({ store }: { store: StoreApi<UpdateState> }) {
  const status = useStore(store, (state) => state.status);
  const install = useStore(store, (state) => state.install);

  if (status.state === 'idle') {
    return null;
  }
  const action = status.state === 'available' ? 'Install' : status.state === 'failed' ? 'Try again' : null;
  return (
    <aside className="update-notice">
      <p role="status" aria-live="polite">
        {describe(status)}
      </p>
      {action === null ? null : (
        <button type="button" onClick={() => void install()}>
          {action}
        </button>
      )}
    </aside>
  );
}
