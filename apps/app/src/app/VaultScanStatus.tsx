import type { UnreadableFile, VaultFolderState } from '@mosaic/core';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { VaultScanState } from '../stores/vault-scan-store';

function folderText(folder: Exclude<VaultFolderState, 'ready'>): string {
  switch (folder) {
    case 'missing':
      return 'The vault folder is gone, or empty while Mosaic holds its files.';
    case 'unreadable':
      return 'The vault folder cannot be read.';
    case 'no-permission':
      return 'Mosaic no longer has permission to read the vault folder.';
  }
}

function reasonText(reason: UnreadableFile['reason']): string {
  return reason === 'permission' ? 'permission denied' : 'could not be read';
}

/**
 * What the last comparison of the vault folder with the index found (UC-17), in the sync region: a vault folder gone,
 * unreadable or no longer permitted, which deletes nothing and asks for the folder again (AF-03); and the files that
 * could not be read, skipped until they can be (AF-02).
 */
export function VaultScanStatus({ store }: { store: StoreApi<VaultScanState> }) {
  const available = useStore(store, (state) => state.available);
  const folder = useStore(store, (state) => state.folder);
  const unreadable = useStore(store, (state) => state.unreadable);
  const canChoose = useStore(store, (state) => state.canChoose);
  const chooseProblem = useStore(store, (state) => state.chooseProblem);
  const chooseFolder = useStore(store, (state) => state.chooseFolder);

  if (!available) {
    return null;
  }
  return (
    <>
      {folder === 'ready' ? null : (
        <div role="alert" className="vault-folder-alert">
          <p>{folderText(folder)} Nothing in it was compared, and nothing was deleted.</p>
          {canChoose ? (
            <button type="button" onClick={() => void chooseFolder()}>
              Choose the vault folder
            </button>
          ) : null}
          {chooseProblem === null ? null : <p className="field-error">{chooseProblem}</p>}
        </div>
      )}
      {unreadable.length === 0 ? null : (
        <div className="vault-unreadable">
          <span>
            {unreadable.length === 1 ? '1 file' : `${String(unreadable.length)} files`} of the vault folder could not be
            read, and {unreadable.length === 1 ? 'is' : 'are'} skipped until {unreadable.length === 1 ? 'it' : 'they'}{' '}
            can be:
          </span>
          <ul aria-label="Files that could not be read">
            {unreadable.map((file) => (
              <li key={file.path}>
                {file.path}: {reasonText(file.reason)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
