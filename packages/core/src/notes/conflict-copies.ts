import { FORBIDDEN_NAME_CHARACTERS, isNameTaken, MAX_NAME_BYTES, sameEntryName } from './entry-names';

// Conflict copies (UC-16, FR-SY-05, FR-SY-07): when two devices changed the same lines of a note, or the same drawing or
// attachment, the device that merges keeps its own version in the file and writes the other one beside it, in the same
// folder, as `<name> (conflict copy from <device>, <date>)<extension>`, numbered ` 2`, ` 3`… before the extension when
// that name is taken the same day. Every conflict copy is named here, whoever makes it: the sync engine's merge, and the
// editor or the canvas taking in a change made on disk while they had the file open (UC-19 AF-01, UC-26).
//
// A copy is an ordinary file that syncs like any other (AF-02). Which file it copies is read back from its name and its
// folder, never stored: so every device, and an Obsidian user of the same vault, sees the same copies, a copy another
// device made included, and a copy the User renames becomes an ordinary file of its own. A copy follows its file when
// the User renames or moves that file (UC-20), so it stays beside it.

const encoder = new TextEncoder();

/** A conflict copy of a file: its path, and the device and the date its name gives. */
export interface ConflictCopy {
  path: string;
  /** The device whose version the copy holds, as its name spells it. */
  device: string;
  /** The day it was made, `YYYY-MM-DD`. */
  date: string;
}

/** The day a conflict copy made at `at` is named after: the UTC date, `YYYY-MM-DD`, the same on every device. */
export function conflictCopyDate(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** A device's name as a file name can hold it (FR-NO-17): the characters it forbids become hyphens. */
export function deviceNameForCopy(name: string): string {
  let safe = '';
  for (const character of name) {
    safe += FORBIDDEN_NAME_CHARACTERS.includes(character) || character.charCodeAt(0) < 0x20 ? '-' : character;
  }
  safe = safe.trim();
  return safe === '' ? 'another device' : safe;
}

function splitPath(path: string): { folder: string; stem: string; extension: string } {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  return {
    folder: path.slice(0, slash + 1),
    stem: dot > 0 ? name.slice(0, dot) : name,
    extension: dot > 0 ? name.slice(dot) : '',
  };
}

function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/**
 * The path of a new conflict copy of the file at `of`, a vault path, holding `device`'s version on `date`: beside it,
 * free among `taken`, the names in that folder (compared without case, FR-NO-17), the file's name shortened when the copy's
 * would pass 255 bytes, so the name is one every platform can keep (UC-18).
 */
export function conflictCopyPath(of: string, device: string, date: string, taken: Iterable<string>): string {
  const { folder, stem, extension } = splitPath(of);
  const names = [...taken];
  const from = deviceNameForCopy(device);
  for (let n = 1; ; n++) {
    const tail = ` (conflict copy from ${from}, ${date})${n === 1 ? '' : ` ${String(n)}`}${extension}`;
    let head = stem;
    while (head !== '' && utf8Bytes(head + tail) > MAX_NAME_BYTES) {
      head = Array.from(head).slice(0, -1).join('');
    }
    // A name cannot start with the tag: the shortened title keeps a character at least, the ellipsis' place.
    const name = `${head === '' ? '…' : head}${tail}`;
    if (!isNameTaken(name, names)) {
      return `${folder}${name}`;
    }
  }
}

const COPY_NAME =
  /^(?<stem>.+) \(conflict copy from (?<device>.+), (?<date>\d{4}-\d{2}-\d{2})\)(?: (?<n>\d+))?(?<extension>\.[^.]*)?$/u;

/** The number a copy's name ends with, 1 when it has none. */
function copyNumber(path: string): number {
  return Number(COPY_NAME.exec(path.slice(path.lastIndexOf('/') + 1))?.groups?.n ?? '1');
}

/** What a conflict copy's path says: the path of the file it copies, the device and the date; null for another file. */
export function parseConflictCopy(path: string): { of: string; device: string; date: string } | null {
  const slash = path.lastIndexOf('/');
  const match = COPY_NAME.exec(path.slice(slash + 1));
  const groups = match?.groups;
  if (groups?.stem === undefined || groups.device === undefined || groups.date === undefined) {
    return null;
  }
  return {
    of: `${path.slice(0, slash + 1)}${groups.stem}${groups.extension ?? ''}`,
    device: groups.device,
    date: groups.date,
  };
}

/**
 * The files among `paths` that have conflict copies (UC-16 step 2), each with its copies, the earliest first: a copy
 * counts while the file it names is beside it, compared without case.
 */
export function conflictCopiesIn(paths: readonly string[]): Map<string, ConflictCopy[]> {
  const files = new Map(paths.map((path) => [path.normalize('NFC').toLowerCase(), path]));
  const copies = new Map<string, ConflictCopy[]>();
  for (const path of paths) {
    const copy = parseConflictCopy(path);
    const file = copy === null ? undefined : files.get(copy.of.normalize('NFC').toLowerCase());
    if (copy === null || file === undefined || sameEntryName(file, path)) {
      continue;
    }
    copies.set(file, [...(copies.get(file) ?? []), { path, device: copy.device, date: copy.date }]);
  }
  for (const list of copies.values()) {
    list.sort((a, b) =>
      a.date !== b.date
        ? a.date < b.date
          ? -1
          : 1
        : copyNumber(a.path) - copyNumber(b.path) || (a.path < b.path ? -1 : 1),
    );
  }
  return copies;
}

/**
 * Where the conflict copy at `copy` goes when its file is renamed or moved to `to` (UC-20): beside it, after its new
 * name, free among `taken`, the names in that folder; null when `copy` is no conflict copy.
 */
export function renamedConflictCopy(copy: string, to: string, taken: Iterable<string>): string | null {
  const parsed = parseConflictCopy(copy);
  return parsed === null ? null : conflictCopyPath(to, parsed.device, parsed.date, taken);
}
