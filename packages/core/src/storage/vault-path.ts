import { UnsafePathError } from './errors';

// A vault path is relative to the vault's root, with `/` between segments, and names a file every platform can
// store: no way out of the vault (absolute paths, `..`), nothing Windows would read differently (a drive, a
// stream after `:`, a reserved device name, a trailing dot or space), and no control characters.
const FORBIDDEN_CHARACTERS = /[<>:"|?*\\]/u;
/**
 * A name Windows reserves for a device, alone or with any extension (and the spaces it ignores before one): CON, PRN,
 * AUX, NUL, COM0 to COM9 and LPT0 to LPT9, with the superscript digits ¹ ² ³ Windows also reads as digits there.
 */
export const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(\..*)?$/iu;

function hasControlCharacter(segment: string): boolean {
  for (let index = 0; index < segment.length; index += 1) {
    if (segment.charCodeAt(index) < 0x20) {
      return true;
    }
  }
  return false;
}

function isSafeSegment(segment: string): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !FORBIDDEN_CHARACTERS.test(segment) &&
    !hasControlCharacter(segment) &&
    !segment.endsWith('.') &&
    !segment.endsWith(' ') &&
    !WINDOWS_RESERVED_NAME.test(segment)
  );
}

export function isVaultPath(path: string): boolean {
  return path !== '' && path.split('/').every(isSafeSegment);
}

/** Throws UnsafePathError unless `path` is a safe vault path. */
export function assertVaultPath(path: string): void {
  if (!isVaultPath(path)) {
    throw new UnsafePathError();
  }
}

/** The folders that hold `path`, from the vault's top down: `a/b/c.md` is in `a` and `a/b`. */
export function parentFolders(path: string): string[] {
  const segments = path.split('/').slice(0, -1);
  return segments.map((_segment, index) => segments.slice(0, index + 1).join('/'));
}
