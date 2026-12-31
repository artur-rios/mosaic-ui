import { MosaicError } from '@mosaic/core';

/**
 * There is no secure storage to keep the device's secrets in: on Linux, no Secret Service; in a browser, no
 * IndexedDB or WebCrypto. The app says so instead of keeping a key in plain text.
 */
export class SecureStorageUnavailableError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'secure-storage-unavailable',
      'There is no secure storage on this device to keep Mosaic’s keys in. On Linux, install and start a Secret Service such as GNOME Keyring or KWallet.',
      options,
    );
  }
}

/** The secure storage answered with an error, or kept something it can no longer read. */
export class SecureStorageFailedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('secure-storage-failed', 'The secure storage could not keep or read a secret.', options);
  }
}

/** The browser offers no Origin Private File System to keep the vault's files in (an old or private browser). */
export class BrowserStorageUnavailableError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'browser-storage-unavailable',
      'This browser cannot keep Mosaic’s files: use a current browser outside private browsing.',
      options,
    );
  }
}

/**
 * Another tab of this browser holds the web version's database: its files open in one tab at a time (OPFS's
 * synchronous access handles are exclusive), so a second tab cannot open them until the first one closes.
 */
export class DatabaseInAnotherTabError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'database-in-another-tab',
      'Mosaic is open in another tab of this browser: close that tab, then reload this one.',
      options,
    );
  }
}
