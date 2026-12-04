/**
 * Where a device keeps its secrets: its keys, the unlocked vault key, its session and drive tokens. Each platform
 * supplies one: the OS keychain through Tauri commands in the app, the keychain or an opted-in key file in the
 * CLI. Secrets are strings (binary keys are encoded by their owner) and never reach SQLite or a log.
 */
export interface SecureStorage {
  /** The secret stored under `name`, or null when there is none. */
  get(name: string): Promise<string | null>;
  /** Stores `secret` under `name`, replacing any secret already there. */
  set(name: string, secret: string): Promise<void>;
  /** Removes the secret under `name`; answers whether there was one. */
  delete(name: string): Promise<boolean>;
}
