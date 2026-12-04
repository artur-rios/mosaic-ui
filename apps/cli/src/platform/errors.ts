import { MosaicError } from '@mosaic/core';

/** Where the CLI keeps its secrets cannot be used: no keychain and no key file opted in, or a broken key file. */
export class SecureStorageUnavailableError extends MosaicError {
  constructor(message: string, options?: ErrorOptions) {
    super('secure-storage-unavailable', message, options);
  }
}

/** The key file is not private to its user, so it is not used (FR-CL-07). */
export class KeyFileInsecureError extends MosaicError {
  constructor(path: string) {
    super(
      'key-file-insecure',
      `The key file ${path} can be read or changed by other users: make it private to you (chmod 600) or delete it.`,
    );
  }
}

/** The data folder cannot be created, opened or written. */
export class DataFolderUnusableError extends MosaicError {
  constructor(path: string, options?: ErrorOptions) {
    super('data-folder-unusable', `The data folder ${path} cannot be used.`, options);
  }
}

/** The user stopped a question with Ctrl-C. */
export class InputCancelledError extends MosaicError {
  constructor() {
    super('input-cancelled', 'Cancelled.');
  }
}
