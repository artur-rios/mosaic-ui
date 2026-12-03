import { MosaicError } from '../errors';

// The messages never name the path: a vault path is the name of a note or a file, which the remotes only ever
// hold encrypted, so it stays out of logs and error output too.

/** A path that could reach outside the vault, or that Windows or Android could not store. */
export class UnsafePathError extends MosaicError {
  constructor() {
    super('unsafe-path', 'The path is not a safe vault path.');
  }
}

export class VaultFileNotFoundError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('vault-file-not-found', 'The vault has no file at that path.', options);
  }
}

/** The path is already taken: by a file where a new one would go, or by a file where a folder is needed. */
export class VaultPathTakenError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('vault-path-taken', 'The vault already has a file or folder at that path.', options);
  }
}
