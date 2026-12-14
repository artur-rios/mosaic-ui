import { DeviceSessionStore } from '../accounts/device-session-store';
import type { SecureStorage } from '../platform/secure-storage';
import { AgentKeyStore } from '../vault/agent-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { LocalDeviceStore } from './device-vault';

/**
 * How this device keeps the vault (UC-54, FR-RM-01): on this device only, never synced and unencrypted (FR-VK-23),
 * through a Mosaic server at an address, or through a folder on the computer that the desktop app and the CLI share
 * (UC-56), at its absolute path, or through Mosaic's app folder in the Dropbox account this device connected (UC-57),
 * whose tokens are in secure storage. OneDrive is asked about but not chosen yet: UC-58 brings it. A setting of the
 * device, never synced; changing it is UC-55's.
 */
export type Keeping =
  { kind: 'device' } | { kind: 'server'; url: string } | { kind: 'folder'; path: string } | { kind: 'dropbox' };

/** The name the answer is kept under among the device's settings. */
export const KEEPING_SETTING = 'mosaic.keeping';

/** The answer as it is kept. */
export function serializeKeeping(keeping: Keeping): string {
  switch (keeping.kind) {
    case 'device':
      return JSON.stringify({ kind: 'device' });
    case 'server':
      return JSON.stringify({ kind: 'server', url: keeping.url });
    case 'folder':
      return JSON.stringify({ kind: 'folder', path: keeping.path });
    case 'dropbox':
      return JSON.stringify({ kind: 'dropbox' });
  }
}

/** The answer kept as `stored`; null when there is none, or none this version can read, so the question is asked. */
export function parseKeeping(stored: string | null): Keeping | null {
  if (stored === null) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { kind, url, path } = value as { kind?: unknown; url?: unknown; path?: unknown };
  if (kind === 'device') {
    return { kind: 'device' };
  }
  if (kind === 'server' && typeof url === 'string' && url.trim() !== '') {
    return { kind: 'server', url };
  }
  if (kind === 'folder' && typeof path === 'string' && path.trim() !== '') {
    return { kind: 'folder', path };
  }
  if (kind === 'dropbox') {
    return { kind: 'dropbox' };
  }
  return null;
}

/**
 * The answer of a device that holds a vault, or a session, from before it was asked: a device signed in to a server, or
 * holding a full or an agent device's keys, keeps the vault through the server at `serverUrl`, the build's (UC-54, the
 * decision for existing installs); one holding a device-only vault keeps it on the device. Null on a device that holds
 * none, which is asked; and when secure storage cannot be read, or a server's device has no address to keep.
 */
export async function keepingOfExistingInstall(
  storage: SecureStorage,
  serverUrl: string | null,
): Promise<Keeping | null> {
  try {
    const signedIn = (await new DeviceSessionStore(storage).load()) !== null;
    if (!signedIn && (await new LocalDeviceStore(storage).load()) !== null) {
      return { kind: 'device' };
    }
    const holdsKeys =
      signedIn ||
      (await new VaultKeyStore(storage).load()) !== null ||
      (await new AgentKeyStore(storage).load()) !== null;
    return holdsKeys && serverUrl !== null ? { kind: 'server', url: serverUrl } : null;
  } catch {
    return null;
  }
}
