import { MosaicError } from '../errors';
import { WINDOWS_RESERVED_NAME } from '../storage/vault-path';

// The names of the vault's notes, folders, drawings and attachments (FR-NO-17, UC-18 AF-01, UC-20 AF-01): one rule in
// the core, so the app and the CLI refuse the same names on every platform.
//
// A vault syncs to every platform, so a name must be one every platform can keep: none of the characters Windows
// forbids, no name Windows reserves for a device (with any extension), no trailing space or period (Windows drops
// them), and at most 255 bytes of UTF-8, the longest file name of ext4 and of Android's file systems.
//
// "Already used in its folder" ignores case, on every platform: Windows, Android's shared storage and macOS compare
// names without case, so two names that differ only in case, though Linux and the browser's Origin Private File System
// could keep them apart, would be one file on those devices. Names are compared in Unicode's composed form (NFC) for the
// same reason: macOS and other apps may write a name decomposed.

/** The characters FR-NO-17 forbids in a name, as Windows does. */
export const FORBIDDEN_NAME_CHARACTERS: readonly string[] = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];

/** The longest name, in bytes of UTF-8, extension included. */
export const MAX_NAME_BYTES = 255;

/** Why a name cannot be used. */
export type EntryNameProblem =
  'empty' | 'forbidden-character' | 'reserved' | 'trailing-space-or-period' | 'too-long' | 'taken';

const PROBLEM_TEXT: Readonly<Record<EntryNameProblem, string>> = {
  empty: 'Enter a name.',
  'forbidden-character': 'A name cannot contain \\ / : * ? " < > | or control characters.',
  reserved:
    'Windows reserves this name for a device (CON, PRN, AUX, NUL, COM0 to COM9, LPT0 to LPT9), with any extension.',
  'trailing-space-or-period': 'A name cannot end with a space or a period.',
  'too-long': `The name is too long: at most ${String(MAX_NAME_BYTES)} bytes, with its extension.`,
  taken: 'That name is already used in this folder.',
};

/** What an EntryNameProblem means, for people. */
export function describeNameProblem(problem: EntryNameProblem): string {
  return PROBLEM_TEXT[problem];
}

/** A note's name cannot be used (UC-18 AF-01): `problem` says why. The message never repeats the name. */
export class EntryNameInvalidError extends MosaicError {
  constructor(readonly problem: EntryNameProblem) {
    super('name-invalid', PROBLEM_TEXT[problem]);
  }
}

/** A folder's path holds a name that cannot be used: `problem` says why. */
export class FolderNameInvalidError extends MosaicError {
  constructor(readonly problem: EntryNameProblem) {
    super('folder-name-invalid', `The folder cannot be used. ${PROBLEM_TEXT[problem]}`);
  }
}

function hasForbiddenCharacter(name: string): boolean {
  for (const character of name) {
    if (FORBIDDEN_NAME_CHARACTERS.includes(character) || character.charCodeAt(0) < 0x20) {
      return true;
    }
  }
  return false;
}

const encoder = new TextEncoder();

/** What is wrong with `name` itself, wherever it goes; null when it can be used. */
export function entryNameProblem(name: string): Exclude<EntryNameProblem, 'taken'> | null {
  if (name === '') {
    return 'empty';
  }
  if (hasForbiddenCharacter(name)) {
    return 'forbidden-character';
  }
  if (WINDOWS_RESERVED_NAME.test(name)) {
    return 'reserved';
  }
  if (name.endsWith(' ') || name.endsWith('.')) {
    return 'trailing-space-or-period';
  }
  if (encoder.encode(name).length > MAX_NAME_BYTES) {
    return 'too-long';
  }
  return null;
}

/** The form two names are compared in: composed, in lower case. */
function comparable(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** Whether two names are one name for every platform of the vault. */
export function sameEntryName(a: string, b: string): boolean {
  return comparable(a) === comparable(b);
}

/** Whether `name` is already used among `siblings`, the names in its folder. */
export function isNameTaken(name: string, siblings: Iterable<string>): boolean {
  const wanted = comparable(name);
  for (const sibling of siblings) {
    if (comparable(sibling) === wanted) {
      return true;
    }
  }
  return false;
}

/** The longest extension, in bytes of UTF-8, kept apart from the name it numbers; a longer one is part of the name. */
const MAX_EXTENSION_BYTES = 32;

/** `stem` and `tail` within the longest name, the stem shortened by whole characters when needed. */
function fitted(stem: string, tail: string): string {
  let head = stem;
  while (head !== '' && encoder.encode(head + tail).length > MAX_NAME_BYTES) {
    head = Array.from(head).slice(0, -1).join('');
  }
  return head + tail;
}

/**
 * `name`, or, while it is taken among `siblings` (compared without case) or Windows reserves it, the first of
 * `<stem> 1<extension>`, `<stem> 2`… that is not, its stem shortened to fit 255 bytes: how the vault numbers a name in
 * use, for a file added to a note (UC-23) and one restored from the Trash (UC-51 AF-01), as sync numbers a file another
 * device put at a path in use. A name with another problem, which no number mends, is numbered only while taken.
 */
export function freeEntryName(name: string, siblings: Iterable<string>): string {
  const taken = [...siblings];
  const mendable = (problem: EntryNameProblem | null) =>
    problem === null || problem === 'reserved' || problem === 'too-long';
  const strict = mendable(entryNameProblem(name));
  const dot = name.lastIndexOf('.');
  // An "extension" too long to be one is part of the name, which can then be shortened.
  const [stem, extension] =
    dot > 0 && encoder.encode(name.slice(dot)).length <= MAX_EXTENSION_BYTES
      ? [name.slice(0, dot), name.slice(dot)]
      : [name, ''];
  for (let n = 0; ; n++) {
    const candidate = fitted(stem, `${n === 0 ? '' : ` ${String(n)}`}${extension}`);
    if ((!strict || entryNameProblem(candidate) === null) && !isNameTaken(candidate, taken)) {
      return candidate;
    }
  }
}

const NOTE_EXTENSION = '.md';

/** A name as the User typed it, without the `.md` they may have added. */
function withoutExtension(name: string): string {
  return name.toLowerCase().endsWith(NOTE_EXTENSION) ? name.slice(0, -NOTE_EXTENSION.length) : name;
}

/** A note's file name: the name with `.md`, added once whether or not the User typed it. */
export function noteFileName(name: string): string {
  return `${withoutExtension(name)}${NOTE_EXTENSION}`;
}

/** Whether a vault path is a note's: a Markdown file. */
export function isNotePath(path: string): boolean {
  return path.toLowerCase().endsWith(NOTE_EXTENSION);
}

/** A file's name as the file tree shows it: a note's without `.md`. */
export function noteTitle(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return isNotePath(name) ? name.slice(0, -NOTE_EXTENSION.length) : name;
}

/**
 * The file name of a new note named `name` in a folder holding `siblings` (UC-18 step 3, AF-01); EntryNameInvalidError
 * says why it cannot be used.
 */
export function checkNoteName(name: string, siblings: Iterable<string>): string {
  const title = withoutExtension(name);
  const problem = entryNameProblem(title) ?? entryNameProblem(noteFileName(title));
  if (problem !== null) {
    throw new EntryNameInvalidError(problem);
  }
  const fileName = noteFileName(title);
  if (isNameTaken(fileName, siblings)) {
    throw new EntryNameInvalidError('taken');
  }
  return fileName;
}

/**
 * A folder as a vault path, `''` for the vault's root: leading and trailing slashes are dropped, and every name in it
 * must be one the vault can hold; FolderNameInvalidError says why not.
 */
export function checkFolderPath(folder: string): string {
  const trimmed = folder.replace(/^\/+|\/+$/gu, '');
  if (trimmed === '') {
    return '';
  }
  for (const segment of trimmed.split('/')) {
    const problem = entryNameProblem(segment);
    if (problem !== null) {
      throw new FolderNameInvalidError(problem);
    }
  }
  return trimmed;
}
