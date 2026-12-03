import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { HomeState, ServerStatus } from '../stores/home-store';

function describeServer(server: ServerStatus): string {
  switch (server.state) {
    case 'not-configured':
      return 'No server is configured.';
    case 'checking':
      return `Checking the server at ${server.url}…`;
    case 'reachable':
      return `The server at ${server.url} answers (version ${server.version}).`;
    case 'unreachable':
      return `The server at ${server.url} cannot be reached.`;
  }
}

export interface HomeScreenProps {
  version: string;
  store: StoreApi<HomeState>;
}

/** The foundation's home screen: the app's version and whether its server answers, until Today replaces it. */
export function HomeScreen({ version, store }: HomeScreenProps) {
  const server = useStore(store, (state) => state.server);
  const checkServer = useStore(store, (state) => state.checkServer);

  useEffect(() => {
    void checkServer();
  }, [checkServer]);

  return (
    <section className="home">
      <h1>Mosaic</h1>
      <p>Version {version}</p>
      <p role="status" aria-live="polite">
        {describeServer(server)}
      </p>
      {server.state === 'unreachable' || server.state === 'reachable' ? (
        <button type="button" onClick={() => void checkServer()}>
          Check again
        </button>
      ) : null}
    </section>
  );
}
