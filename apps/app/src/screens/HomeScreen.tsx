import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { HomeState, LocalDataStatus, ServerStatus } from '../stores/home-store';

function describeServer(server: ServerStatus): string {
  switch (server.state) {
    case 'not-configured':
      return 'No server is configured.';
    case 'kept-on-device':
      return 'The vault is kept on this device only: there is no server.';
    case 'checking':
      return `Checking the server at ${server.url}…`;
    case 'reachable':
      return `The server at ${server.url} answers (version ${server.version}).`;
    case 'unreachable':
      return `The server at ${server.url} cannot be reached.`;
  }
}

function describeLocalData(localData: LocalDataStatus): string {
  switch (localData.state) {
    case 'opening':
      return 'Opening the data on this device…';
    case 'ready':
      return `The data on this device is ready (schema version ${localData.schemaVersion}).`;
    case 'failed':
      return `The data on this device cannot be opened${LOCAL_DATA_FAILURES[localData.code] ?? '.'}`;
  }
}

/** Why the data cannot be opened, when the User can do something about it: the browser's two refusals (web version). */
const LOCAL_DATA_FAILURES: Readonly<Record<string, string>> = {
  'database-in-another-tab': ': Mosaic is open in another tab of this browser. Close that tab, then reload this one.',
  'browser-storage-unavailable':
    ': this browser does not let Mosaic keep files, as in a private window. Use a current browser outside private browsing.',
};

export interface HomeScreenProps {
  version: string;
  store: StoreApi<HomeState>;
}

/**
 * The app's version, whether its server answers and whether the data on this device opened: on the home screen, and in
 * the Today dashboard's own section about this device (UC-38).
 */
export function DeviceStatus({ version, store }: HomeScreenProps) {
  const server = useStore(store, (state) => state.server);
  const localData = useStore(store, (state) => state.localData);
  const checkServer = useStore(store, (state) => state.checkServer);

  useEffect(() => {
    void checkServer();
  }, [checkServer]);

  return (
    <>
      <p>Version {version}</p>
      <p role="status" aria-label="Server" aria-live="polite">
        {describeServer(server)}
      </p>
      <p role="status" aria-label="Data on this device" aria-live="polite">
        {describeLocalData(localData)}
      </p>
      {server.state === 'unreachable' || server.state === 'reachable' ? (
        <button type="button" onClick={() => void checkServer()}>
          Check again
        </button>
      ) : null}
    </>
  );
}

/**
 * The home screen of a device without the vault's keys, signed out or locked: the app's version and whether its server
 * answers. Once the vault is unlocked, the Today dashboard is the home (UC-38).
 */
export function HomeScreen({ version, store }: HomeScreenProps) {
  return (
    <section className="screen-steps home">
      <h1>Mosaic</h1>
      <DeviceStatus version={version} store={store} />
    </section>
  );
}
