import type { KeyringAddon, KeyringEntry, KeyringEntryOptions } from './keyring-addon';

/**
 * A stand-in for @napi-rs/keyring's add-on, for tests: an in-memory keychain that records how entries were made,
 * and that can act as a machine without a keychain, whose entries fail as the add-on's do.
 */
export function createFakeKeyringAddon(options: { available: boolean }) {
  const secrets = new Map<string, string>();
  const created: { service: string; username: string; options?: KeyringEntryOptions }[] = [];
  const unavailable = () => Promise.reject(new Error('Platform failure: DBus error: org.freedesktop.secrets'));

  class AsyncEntry implements KeyringEntry {
    private readonly key: string;

    constructor(service: string, username: string, entryOptions?: KeyringEntryOptions) {
      created.push({ service, username, ...(entryOptions === undefined ? {} : { options: entryOptions }) });
      this.key = `${service}/${username}`;
    }

    getPassword(): Promise<string | null> {
      return options.available ? Promise.resolve(secrets.get(this.key) ?? null) : unavailable();
    }

    setPassword(password: string): Promise<void> {
      if (!options.available) {
        return unavailable();
      }
      secrets.set(this.key, password);
      return Promise.resolve();
    }

    deleteCredential(): Promise<boolean> {
      return options.available ? Promise.resolve(secrets.delete(this.key)) : unavailable();
    }
  }

  const addon: KeyringAddon = { AsyncEntry };
  return { addon, secrets, created };
}
