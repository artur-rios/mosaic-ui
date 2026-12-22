import type { KeychainStatus, SecureStorageBackend } from '../platform/secure-storage';
import type { Services } from '../services';

/** `mosaic about --json`'s shape: kept within a major version (NFR-24). */
export interface AboutReport {
  version: string;
  /** The data folder in use. */
  dataDir: string;
  /** How many migrations the database holds. */
  schemaVersion: number;
  /** How many of them this run applied: opening the data folder applies what is missing (IR-13). */
  migrationsApplied: number;
  /** The default server of this build, or null. */
  server: string | null;
  keychain: KeychainStatus;
  secureStorage: SecureStorageBackend;
}

/** Opens the data folder, which applies its migrations, and reports what the CLI runs with. */
export async function about(services: Services, warn: (code: string, message: string) => void): Promise<AboutReport> {
  const folder = await services.openDataFolder();
  folder.close();
  const secureStorage = await services.chooseSecureStorage(warn);
  return {
    version: services.version,
    dataDir: folder.dataDir,
    schemaVersion: folder.migration.schemaVersion,
    migrationsApplied: folder.migration.applied,
    server: services.serverUrl,
    keychain: secureStorage.keychain,
    secureStorage: secureStorage.backend,
  };
}

function describeSecureStorage(report: AboutReport): string {
  switch (report.secureStorage) {
    case 'keychain':
      return 'the system keychain';
    case 'key-file':
      return 'a key file in the data folder';
    case 'none': {
      const reason = report.keychain === 'not-loaded' ? "the keychain's add-on did not load" : 'no system keychain';
      return `none (${reason}; MOSAIC_CLI_KEY_FILE=1 opts in to a key file)`;
    }
  }
}

export function formatAbout(report: AboutReport): string {
  const applied =
    report.migrationsApplied === 0
      ? ''
      : ` (${report.migrationsApplied} migration${report.migrationsApplied === 1 ? '' : 's'} applied now)`;
  return [
    `mosaic ${report.version}`,
    `Data folder:    ${report.dataDir}`,
    `Schema version: ${report.schemaVersion}${applied}`,
    `Server:         ${report.server ?? 'none set'}`,
    `Secure storage: ${describeSecureStorage(report)}`,
  ].join('\n');
}
