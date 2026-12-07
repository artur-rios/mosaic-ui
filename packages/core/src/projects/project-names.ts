import { MosaicError } from '../errors';

// A project's name and key (UC-28 steps 2-3, UC-29, FR-PJ-01, FR-PJ-02, FR-PJ-11): the name is unique in the vault ignoring case,
// and the key, which addresses the project and its issues (`app#12`, FR-CL-05), is 1 to 20 lowercase letters, digits
// and hyphens, unique in the vault. The app suggests the key from the name; the User may change it.

/**
 * The Inbox's name and key (FR-PJ-03, System Requirements Document §4.10): they are left to it, so no other project takes
 * either, even once the Inbox is renamed or given another key (UC-29), and the Inbox may take them back.
 */
export const INBOX_NAME = 'Inbox';
export const INBOX_KEY = 'inbox';

/** The longest key (FR-PJ-11). */
export const MAX_PROJECT_KEY_LENGTH = 20;

const KEY_PATTERN = /^[a-z0-9-]+$/u;

/** AF-01: the name is empty. */
export class ProjectNameRequiredError extends MosaicError {
  constructor() {
    super('project-name-required', 'A project needs a name.');
  }
}

/** AF-02: another project has the name, ignoring case. */
export class ProjectNameTakenError extends MosaicError {
  constructor() {
    super('project-name-taken', 'Another project already has this name (names are compared ignoring case).');
  }
}

/** AF-03: the key is empty. */
export class ProjectKeyRequiredError extends MosaicError {
  constructor() {
    super('project-key-required', 'A project needs a key: up to 20 lowercase letters, digits and hyphens.');
  }
}

/** AF-03: the key is longer than 20 characters. */
export class ProjectKeyTooLongError extends MosaicError {
  constructor() {
    super('project-key-too-long', `A project key has at most ${String(MAX_PROJECT_KEY_LENGTH)} characters.`);
  }
}

/** AF-03: the key has other characters than lowercase letters, digits and hyphens. */
export class ProjectKeyInvalidError extends MosaicError {
  constructor() {
    super(
      'project-key-invalid',
      'A project key has only lowercase letters (a to z), digits and hyphens: no capitals, spaces or accents.',
    );
  }
}

/** AF-03: another project has the key. */
export class ProjectKeyTakenError extends MosaicError {
  constructor() {
    super('project-key-taken', 'Another project already has this key.');
  }
}

/** The name Inbox, ignoring case, given to another project than the Inbox: it is left to the Inbox. */
export class ProjectNameReservedError extends MosaicError {
  constructor() {
    super('project-name-reserved', `The name ${INBOX_NAME} is left to the Inbox: no other project can take it.`);
  }
}

/** The key inbox given to another project than the Inbox: it is left to the Inbox. */
export class ProjectKeyReservedError extends MosaicError {
  constructor() {
    super('project-key-reserved', `The key ${INBOX_KEY} is left to the Inbox: no other project can take it.`);
  }
}

/** No project out of the Trash has the key (or identifier) given, as after its key changed (UC-29). */
export class ProjectNotFoundError extends MosaicError {
  constructor() {
    super('project-not-found', 'There is no project with this key.');
  }
}

/** The form two names are compared in (FR-PJ-01): composed, in lower case, as the vault's file names are. */
function comparable(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** Whether two project names are one name in the vault: the same ignoring case and composition. */
export function sameProjectName(a: string, b: string): boolean {
  return comparable(a) === comparable(b);
}

/** The name a project is saved with: composed, without the spaces around it. ProjectNameRequiredError when empty. */
export function checkProjectName(name: string): string {
  const kept = name.normalize('NFC').trim();
  if (kept === '') {
    throw new ProjectNameRequiredError();
  }
  return kept;
}

/** Refuses a key that is not 1 to 20 lowercase letters, digits and hyphens, saying why (AF-03). */
export function checkProjectKey(key: string): void {
  if (key === '') {
    throw new ProjectKeyRequiredError();
  }
  if (key.length > MAX_PROJECT_KEY_LENGTH) {
    throw new ProjectKeyTooLongError();
  }
  if (!KEY_PATTERN.test(key)) {
    throw new ProjectKeyInvalidError();
  }
}

/** `key` with `-<n>` at its end, its start shortened so it stays within 20 characters: `app` → `app-2`. */
export function numberedProjectKey(key: string, n: number): string {
  const suffix = `-${String(n)}`;
  const start = key.slice(0, MAX_PROJECT_KEY_LENGTH - suffix.length).replace(/-+$/u, '');
  return `${start}${suffix}`;
}

/** `name` with ` <n>` at its end, as a note's numbered name has: `Work` → `Work 2`. */
export function numberedProjectName(name: string, n: number): string {
  return `${name} ${String(n)}`;
}

/**
 * The key the app suggests for `name` (step 2, FR-PJ-11): its letters without accents, in lower case, its digits, and a
 * hyphen for each run of anything else, within 20 characters; the next numbered key when another project has it. Empty
 * when the name has no letter or digit it can use, such as one in another script: the User types the key.
 */
export function suggestProjectKey(name: string, taken: Iterable<string>): string {
  const base = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+/u, '')
    .slice(0, MAX_PROJECT_KEY_LENGTH)
    .replace(/-+$/u, '');
  if (base === '') {
    return '';
  }
  const used = new Set(taken);
  let key = base;
  for (let n = 2; used.has(key); n++) {
    key = numberedProjectKey(base, n);
  }
  return key;
}
