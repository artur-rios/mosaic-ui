/**
 * The base of every error the core and the apps raise on purpose. Its `code` is stable and machine-readable (the
 * CLI prints it in `--json` mode and maps it to an exit status); its message is for people.
 *
 * A message never holds a key, a token, a passphrase or the contents of a file or a record (Operations &
 * Infrastructure Document §4): when a cause carries such data, it stays in `cause`, which is never printed.
 */
export class MosaicError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.name = new.target.name;
  }
}

/** An operation whose behavior arrives with a later use case: the skeletons of the foundation raise it. */
export class NotAvailableYetError extends MosaicError {
  readonly useCase: string;

  constructor(feature: string, useCase: string) {
    super('not-available-yet', `${feature} is not available yet: it comes with ${useCase}.`);
    this.useCase = useCase;
  }
}

export function isMosaicError(value: unknown): value is MosaicError {
  return value instanceof MosaicError;
}
