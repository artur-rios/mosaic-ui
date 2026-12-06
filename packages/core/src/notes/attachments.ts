import { MosaicError } from '../errors';
import { formatBytes } from '../sizes';
import { isDrawingPath } from './drawings';
import { entryNameProblem, FORBIDDEN_NAME_CHARACTERS, isNameTaken, MAX_NAME_BYTES } from './entry-names';
import { linkText, type LinkTargets } from './links';

// Attachments (UC-23, FR-NO-16): files the User adds to a note, copied into the vault's attachments folder under a name
// every platform can keep (FR-NO-17), and embedded in the note as Obsidian embeds them, `![[name]]`. An attachment syncs
// as an item of kind `attachment`, its bytes as they are, named by its path in the vault.

/** The item kind of an attachment: a file of the vault folder, merged by keeping both versions (UC-16 AF-01). */
export const ATTACHMENT_KIND = 'attachment';

/** The folder new attachments go in, at the vault's top, until the User picks another. */
export const DEFAULT_ATTACHMENTS_FOLDER = 'attachments';

/** The device setting naming the attachments folder: this device's own, like the templates folder (FR-NO-03). */
export const ATTACHMENTS_FOLDER_KEY = 'notes.attachments-folder';

/** What an attachment's name becomes when nothing of the name given can be kept. */
const FALLBACK_NAME = 'Attachment';

/** The longest extension kept whole when a name is shortened, the period included. */
const MAX_EXTENSION_BYTES = 32;

/**
 * Characters a name may hold (FR-NO-17) that an embed's link cannot: `#` and `^` start a heading or a block, `[` and `]`
 * end the link. Obsidian refuses them in names for that reason.
 */
const LINK_CHARACTERS: readonly string[] = ['#', '^', '[', ']'];

/**
 * What an embed shows inside the note: an image, a PDF, a drawing's preview (UC-26 step 3), a note, or a link that opens
 * the file (AF-03).
 */
export type EmbedKind = 'image' | 'pdf' | 'drawing' | 'note' | 'other';

/** The media type of each extension shown inside notes, which its bytes are given as to the web view. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
};

/** The extension a pasted image of each media type is saved with. */
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
};

const encoder = new TextEncoder();

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** What the embed of the file at `path` shows inside notes. */
export function embedKindOf(path: string): EmbedKind {
  const extension = extensionOf(path);
  if (extension === 'md') {
    return 'note';
  }
  if (extension === 'pdf') {
    return 'pdf';
  }
  if (isDrawingPath(path)) {
    return 'drawing';
  }
  return Object.hasOwn(MEDIA_TYPES, extension) ? 'image' : 'other';
}

/**
 * Extensions of files the system runs rather than shows: programs, installers, scripts and shortcuts to them, on Windows,
 * Linux and Android. The installed apps never open these with the system (UC-23 AF-03): a file that came from the
 * vault is no program to start. The desktop shell checks again (src-tauri/crates/mosaic-open), which must list the same.
 */
const PROGRAM_EXTENSIONS: ReadonlySet<string> = new Set([
  'apk',
  'app',
  'appimage',
  'appx',
  'appxbundle',
  'bat',
  'bin',
  'cmd',
  'com',
  'cpl',
  'deb',
  'desktop',
  'dll',
  'exe',
  'gadget',
  'hta',
  'inf',
  'ins',
  'isp',
  'jar',
  'js',
  'jse',
  'ksh',
  'lnk',
  'msc',
  'msi',
  'msix',
  'msixbundle',
  'msp',
  'mst',
  'pif',
  'ps1',
  'ps1xml',
  'ps2',
  'psc1',
  'psm1',
  'py',
  'pyc',
  'pyw',
  'reg',
  'rpm',
  'run',
  'scf',
  'scr',
  'sct',
  'sh',
  'shb',
  'url',
  'vb',
  'vbe',
  'vbs',
  'ws',
  'wsc',
  'wsf',
  'wsh',
  'xbap',
]);

/** Whether the file at `path` is one the system would run (a program, an installer, a script): never opened. */
export function isProgramFile(path: string): boolean {
  return PROGRAM_EXTENSIONS.has(extensionOf(path));
}

/** The media type of the file at `path` as the web view reads it; `application/octet-stream` for any other. */
export function mediaTypeOf(path: string): string {
  const extension = extensionOf(path);
  return Object.hasOwn(MEDIA_TYPES, extension) ? (MEDIA_TYPES[extension] ?? '') : 'application/octet-stream';
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * The name of an image pasted from the clipboard, as Obsidian names it: `Pasted image YYYYMMDDHHMMSS` in local time, with
 * its type's extension (`png` for a type it does not know).
 */
export function pastedImageName(at: Date, type: string): string {
  const stamp = [
    String(at.getFullYear()),
    twoDigits(at.getMonth() + 1),
    twoDigits(at.getDate()),
    twoDigits(at.getHours()),
    twoDigits(at.getMinutes()),
    twoDigits(at.getSeconds()),
  ].join('');
  return `Pasted image ${stamp}.${IMAGE_EXTENSIONS[type.toLowerCase()] ?? 'png'}`;
}

/** The name with what no platform or embed can hold made hyphens, and what Windows drops or would hide it trimmed. */
function cleaned(name: string): string {
  let safe = '';
  for (const character of name) {
    const forbidden =
      FORBIDDEN_NAME_CHARACTERS.includes(character) ||
      LINK_CHARACTERS.includes(character) ||
      character.charCodeAt(0) < 0x20;
    safe += forbidden ? '-' : character;
  }
  // A trailing space or period is dropped by Windows; a leading period hides the file from the tree.
  return safe.replace(/[ .]+$/u, '').replace(/^\.+/u, '');
}

function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** `stem` and `tail` within the longest name, the stem shortened by whole characters when needed. */
function fitted(stem: string, tail: string): string {
  let head = stem;
  while (head !== '' && utf8Bytes(head + tail) > MAX_NAME_BYTES) {
    head = Array.from(head).slice(0, -1).join('');
  }
  return head + tail;
}

/**
 * The name an attachment named `name` takes in a folder holding `siblings` (UC-23 step 2): valid on every platform
 * (FR-NO-17) and in an embed, and unused in the folder in any case: numbered before its extension, ` 1`, ` 2`…, while it
 * is taken or Windows reserves it, and shortened to fit 255 bytes.
 */
export function attachmentName(name: string, siblings: Iterable<string>): string {
  const taken = [...siblings];
  const given = cleaned(name.normalize('NFC'));
  const clean = given.trim() === '' ? FALLBACK_NAME : given;
  const dot = clean.lastIndexOf('.');
  // An "extension" too long to be one is part of the name, which can then be shortened.
  const [stem, extension] =
    dot > 0 && utf8Bytes(clean.slice(dot)) <= MAX_EXTENSION_BYTES
      ? [clean.slice(0, dot), clean.slice(dot)]
      : [clean, ''];
  for (let n = 0; ; n++) {
    const candidate = fitted(stem, `${n === 0 ? '' : ` ${String(n)}`}${extension}`);
    if (entryNameProblem(candidate) === null && !isNameTaken(candidate, taken)) {
      return candidate;
    }
  }
}

/** The embed of the file at `target` in the note at `source`: the shortest link that finds it, as Obsidian writes it. */
export function embedText(target: string, source: string, targets: LinkTargets): string {
  return `![[${linkText(target, source, targets)}]]`;
}

/**
 * UC-23 AF-01: the file is larger than the item limit, so it was not added. The message says the limit and never names
 * the file.
 */
export class AttachmentTooLargeError extends MosaicError {
  constructor(readonly limitBytes: number) {
    super(
      'attachment-too-large',
      `The file is larger than the item limit (${formatBytes(limitBytes)}): it was not added.`,
    );
  }
}
