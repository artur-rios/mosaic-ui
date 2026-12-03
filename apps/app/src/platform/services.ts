import { ServerClient, ServerRemote, type FetchLike } from '@mosaic/core';

import type { BuildConfig } from './build-config';
import type { PlatformKind } from './detect';

/** What a platform supplies to the composition root: its own implementations of the core's interfaces. */
export interface PlatformAdapters {
  kind: PlatformKind;
  /** How the app reaches a server: the browser's fetch by default. */
  fetch?: FetchLike;
}

/** Everything the screens and stores reach the platform and the remotes through, made once at start. */
export interface AppServices {
  readonly version: string;
  readonly platform: PlatformKind;
  /** The configured server's address: the build's default until the settings can change it. */
  readonly serverUrl: string | null;
  /**
   * The configured server's remote, made on first use; InvalidServerAddressError when the address is not an
   * HTTPS URL. Null when no server is configured.
   */
  readonly server: (() => ServerRemote) | null;
}

export interface AppServicesOptions {
  version: string;
  buildConfig: BuildConfig;
  platform: PlatformAdapters;
}

/**
 * The composition root (IR-12): wires the core's interfaces to the implementations of the platform the app runs
 * on, so that the features never know where they run.
 */
export function createAppServices({ version, buildConfig, platform }: AppServicesOptions): AppServices {
  const { serverUrl } = buildConfig;
  let remote: ServerRemote | undefined;
  return {
    version,
    platform: platform.kind,
    serverUrl,
    server:
      serverUrl === null
        ? null
        : () => {
            remote ??= new ServerRemote(new ServerClient({ baseUrl: serverUrl, fetch: platform.fetch }));
            return remote;
          },
  };
}
