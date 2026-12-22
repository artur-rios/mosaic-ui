import type { SecureStorage } from '../platform/secure-storage';

/** SecureStorage in memory, for tests. */
export class MemorySecureStorage implements SecureStorage {
  private readonly secrets = new Map<string, string>();

  get(name: string): Promise<string | null> {
    return Promise.resolve(this.secrets.get(name) ?? null);
  }

  set(name: string, secret: string): Promise<void> {
    this.secrets.set(name, secret);
    return Promise.resolve();
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.secrets.delete(name));
  }
}
