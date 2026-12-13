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

/**
 * The vault folder itself is gone (UC-17 AF-03): it is not made again by a write, since a folder holding only what
 * Mosaic wrote since would then read as every other file deleted. The User puts it back, or chooses it again.
 */
export class VaultFolderGoneError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('vault-folder-gone', 'The vault folder is gone: put it back where it was, or choose it again.', options);
  }
}

/** The build lacks the SQL of a migration its journal lists: a packaging mistake, caught at start. */
export class MigrationMissingError extends MosaicError {
  constructor(tag: string) {
    super('migration-missing', `The migration ${tag} is missing from the build.`);
  }
}

/** A migration failed; none of the pending ones was kept. The SQLite error stays in `cause`. */
export class MigrationFailedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('migration-failed', 'The database could not be brought up to date.', options);
  }
}

/** The database holds migrations this build does not know: a newer Mosaic made it. */
export class SchemaTooNewError extends MosaicError {
  constructor() {
    super('schema-too-new', 'The database was made by a newer version of Mosaic: update this one to open it.');
  }
}
