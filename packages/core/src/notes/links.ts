// Links and embeds between the vault's files (FR-NO-10, FR-NO-11, NFR-13): Obsidian's syntax, `[[Note]]`,
// `[[Note|alias]]`, `[[Note#Heading]]`, `![[file]]`, and Markdown's `[text](path.md)` and `![alt](file)`; resolved as
// Obsidian resolves them, and rewritten, byte for byte outside the link's path, when the file they lead to moves
// (UC-20). Kept apart from any index, so that UC-21's backlinks parse and resolve the same way.
//
// What is code is not a link: fenced code blocks, inline code and Obsidian's `%% comments %%`, as in Obsidian.

/** A link or embed in a note's text. */
export interface NoteLink {
  /** `[[…]]` or `[…](…)`. */
  syntax: 'wikilink' | 'markdown';
  /** `![[…]]` or `![…](…)`: the file shows inside the note. */
  embed: boolean;
  /** The path of the file it leads to, as written, `%XX` decoded in a Markdown link; `''` for the note itself. */
  path: string;
  /** `#Heading` or `#^block`, as written; null when the link leads to the whole file. */
  subpath: string | null;
  /** The alias of a wikilink (or an embed's size), or the text of a Markdown link; null when there is none. */
  display: string | null;
  /** Where the link is in the text: `[start, end)`. */
  start: number;
  end: number;
  /** Where its path is written in the text, encoded as it is: what a rename rewrites. */
  pathStart: number;
  pathEnd: number;
  /** A Markdown link's path written in `<…>`. */
  angle: boolean;
  /** A Markdown link's path written with `%XX` escapes. */
  encoded: boolean;
}

type Range = readonly [number, number];

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const ESCAPE = /%[0-9a-f]{2}/iu;

/** Whether the character at `index` is escaped by an odd run of backslashes before it. */
function escaped(text: string, index: number): boolean {
  let count = 0;
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at--) {
    count++;
  }
  return count % 2 === 1;
}

/** The fenced code blocks of `text`: from their opening fence to the end of their closing one, or of the text. */
export function fencedBlocks(text: string): Range[] {
  const blocks: Range[] = [];
  let open: { start: number; marker: string } | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const end = offset + line.length;
    // A Windows line break's carriage return is not part of the fence's line.
    const fence = FENCE.exec(line.endsWith('\r') ? line.slice(0, -1) : line);
    if (open === null) {
      const marker = fence?.[1];
      if (marker !== undefined && !(marker.startsWith('`') && (fence?.[2] ?? '').includes('`'))) {
        open = { start: offset, marker };
      }
    } else if (
      fence?.[1] !== undefined &&
      fence[1].startsWith(open.marker.charAt(0)) &&
      fence[1].length >= open.marker.length &&
      (fence[2] ?? '').trim() === ''
    ) {
      blocks.push([open.start, end]);
      open = null;
    }
    offset = end + 1;
  }
  if (open !== null) {
    blocks.push([open.start, text.length]);
  }
  return blocks;
}

/** Inline code spans and `%% comments %%` in `text` from `from` to `to`, which holds no fenced block. */
function inlineRegions(text: string, from: number, to: number, regions: Range[]): void {
  let index = from;
  while (index < to) {
    if (text.startsWith('%%', index)) {
      const close = text.indexOf('%%', index + 2);
      const end = close === -1 || close >= to ? to : close + 2;
      regions.push([index, end]);
      index = end;
      continue;
    }
    if (text[index] === '`' && !escaped(text, index)) {
      let run = 1;
      while (text[index + run] === '`') {
        run++;
      }
      const close = closingRun(text, index + run, to, run);
      if (close !== -1) {
        regions.push([index, close + run]);
        index = close + run;
      } else {
        index += run;
      }
      continue;
    }
    index++;
  }
}

/** Where a run of exactly `run` backticks closes a code span opened before `from`, within its paragraph; else -1. */
function closingRun(text: string, from: number, to: number, run: number): number {
  let index = from;
  while (index < to) {
    if (text[index] === '\n' && /^[ \t]*(?:\n|$)/u.test(text.slice(index + 1, index + 80))) {
      return -1;
    }
    if (text[index] === '`') {
      let length = 1;
      while (text[index + length] === '`') {
        length++;
      }
      if (length === run) {
        return index;
      }
      index += length;
      continue;
    }
    index++;
  }
  return -1;
}

/** The parts of `text` that are code or comments, where nothing is a link or a tag, in order. */
export function codeRegions(text: string): Range[] {
  const regions: Range[] = [];
  let from = 0;
  for (const [start, end] of fencedBlocks(text)) {
    inlineRegions(text, from, start, regions);
    regions.push([start, end]);
    from = end;
  }
  inlineRegions(text, from, text.length, regions);
  return regions;
}

function overlaps(regions: readonly Range[], start: number, end: number): boolean {
  return regions.some(([from, to]) => start < to && end > from);
}

function trimmedRange(text: string, start: number, end: number): Range {
  let from = start;
  let to = end;
  while (from < to && /\s/u.test(text[from] ?? '')) {
    from++;
  }
  while (to > from && /\s/u.test(text[to - 1] ?? '')) {
    to--;
  }
  return [from, to];
}

const WIKILINK = /!?\[\[([^[\]\n]+)\]\]/gu;

function wikilinks(text: string, code: readonly Range[]): NoteLink[] {
  const links: NoteLink[] = [];
  for (const match of text.matchAll(WIKILINK)) {
    let start = match.index;
    let embed = match[0].startsWith('!');
    const end = start + match[0].length;
    if (escaped(text, start)) {
      if (!embed) {
        continue;
      }
      embed = false;
      start += 1;
    }
    if (overlaps(code, start, end)) {
      continue;
    }
    const innerStart = match.index + (match[0].startsWith('!') ? 3 : 2);
    const inner = match[1] ?? '';
    const pipe = inner.indexOf('|');
    // In a table, the pipe before an alias is escaped (`\|`): the backslash is not the path's.
    let linkEnd = pipe === -1 ? inner.length : pipe;
    if (pipe > 0 && inner[pipe - 1] === '\\') {
      linkEnd = pipe - 1;
    }
    const hash = inner.slice(0, linkEnd).indexOf('#');
    const pathEnd = hash === -1 ? linkEnd : hash;
    const [pathStart, pathStop] = trimmedRange(text, innerStart, innerStart + pathEnd);
    links.push({
      syntax: 'wikilink',
      embed,
      path: text.slice(pathStart, pathStop),
      subpath: hash === -1 ? null : inner.slice(hash, linkEnd),
      display: pipe === -1 ? null : inner.slice(pipe + 1),
      start,
      end,
      pathStart,
      pathEnd: pathStop,
      angle: false,
      encoded: false,
    });
  }
  return links;
}

/** The index after the `]` that closes the `[` at `open`, brackets inside balanced, on one line; else -1. */
function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    const character = text[index];
    if (character === '\n') {
      return -1;
    }
    if (character === '\\') {
      index++;
    } else if (character === '[') {
      depth++;
    } else if (character === ']') {
      depth--;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return -1;
}

interface Destination {
  rawStart: number;
  rawEnd: number;
  angle: boolean;
  /** The index after the link's `)`. */
  end: number;
}

/** The destination of a Markdown link whose `(` is at `open`, and its title, as CommonMark reads them; else null. */
function destination(text: string, open: number): Destination | null {
  let index = open + 1;
  while (text[index] === ' ' || text[index] === '\t') {
    index++;
  }
  let rawStart: number;
  let rawEnd: number;
  let angle = false;
  if (text[index] === '<') {
    angle = true;
    rawStart = index + 1;
    rawEnd = rawStart;
    while (rawEnd < text.length && text[rawEnd] !== '>' && text[rawEnd] !== '<' && text[rawEnd] !== '\n') {
      rawEnd += text[rawEnd] === '\\' ? 2 : 1;
    }
    if (text[rawEnd] !== '>') {
      return null;
    }
    index = rawEnd + 1;
  } else {
    rawStart = index;
    let depth = 0;
    while (index < text.length) {
      const character = text[index] ?? '';
      if (character === '\\') {
        index += 2;
        continue;
      }
      if (/\s/u.test(character) || (character === ')' && depth === 0)) {
        break;
      }
      depth += character === '(' ? 1 : character === ')' ? -1 : 0;
      index++;
    }
    rawEnd = index;
  }
  while (text[index] === ' ' || text[index] === '\t') {
    index++;
  }
  const quote = text[index];
  if (quote === '"' || quote === "'" || quote === '(') {
    const close = text.indexOf(quote === '(' ? ')' : quote, index + 1);
    if (close === -1) {
      return null;
    }
    index = close + 1;
    while (text[index] === ' ' || text[index] === '\t') {
      index++;
    }
  }
  return text[index] === ')' ? { rawStart, rawEnd, angle, end: index + 1 } : null;
}

function decoded(raw: string): string {
  const unescaped = raw.replace(/\\([!-/:-@[-`{-~])/gu, '$1');
  if (!ESCAPE.test(unescaped)) {
    return unescaped;
  }
  try {
    return decodeURIComponent(unescaped);
  } catch {
    return unescaped;
  }
}

/** A Markdown link to an address with a scheme (a web page, `mosaic://task/…`): where it is, and the address. */
export interface AddressLink {
  /** Where the link is in the text: `[start, end)`. */
  start: number;
  end: number;
  /** Its destination as written, without the `<…>` around it. */
  address: string;
}

/** The Markdown links of `text` outside `taken`, to the vault's files; those to addresses go to `addresses` when given. */
function markdownLinks(text: string, taken: readonly Range[], addresses?: AddressLink[]): NoteLink[] {
  const links: NoteLink[] = [];
  let index = text.indexOf('[');
  while (index !== -1) {
    const textEnd = escaped(text, index) || overlaps(taken, index, index + 1) ? -1 : closingBracket(text, index);
    const target = textEnd === -1 || text[textEnd] !== '(' ? null : destination(text, textEnd);
    if (target === null || overlaps(taken, index, target.end)) {
      index = text.indexOf('[', index + 1);
      continue;
    }
    const raw = text.slice(target.rawStart, target.rawEnd);
    const hash = raw.indexOf('#');
    const rawPath = hash === -1 ? raw : raw.slice(0, hash);
    if (!SCHEME.test(raw)) {
      const embed = text[index - 1] === '!' && !escaped(text, index - 1);
      links.push({
        syntax: 'markdown',
        embed,
        path: decoded(rawPath),
        subpath: hash === -1 ? null : decoded(raw.slice(hash)),
        display: text.slice(index + 1, textEnd - 1),
        start: embed ? index - 1 : index,
        end: target.end,
        pathStart: target.rawStart,
        pathEnd: target.rawStart + rawPath.length,
        angle: target.angle,
        encoded: ESCAPE.test(rawPath),
      });
    } else {
      addresses?.push({ start: index, end: target.end, address: raw });
    }
    index = text.indexOf('[', target.end);
  }
  return links;
}

/** The links and embeds of a note's text, in order, leaving out code, comments and links to web addresses. */
export function parseLinks(text: string): NoteLink[] {
  const code = codeRegions(text);
  const wiki = wikilinks(text, code);
  const taken: Range[] = [...code, ...wiki.map((link): Range => [link.start, link.end])];
  return [...wiki, ...markdownLinks(text, taken)].sort((a, b) => a.start - b.start);
}

/**
 * The Markdown links of a note's text to addresses with a scheme (UC-37: `mosaic://task/<id>`, the task a checklist line
 * became), in order, leaving out code and comments, as parseLinks reads the others.
 */
export function parseAddressLinks(text: string): AddressLink[] {
  const code = codeRegions(text);
  const taken: Range[] = [...code, ...wikilinks(text, code).map((link): Range => [link.start, link.end])];
  const addresses: AddressLink[] = [];
  markdownLinks(text, taken, addresses);
  return addresses;
}

// Resolution ------------------------------------------------------------------------------------------------------

/** How two paths are compared: composed (NFC), without case, as names are on every platform (FR-NO-17). */
function comparable(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function isNote(path: string): boolean {
  return path.toLowerCase().endsWith('.md');
}

/** `relative` joined to `folder`, `.` and `..` followed; null when it leaves the vault. */
function joined(folder: string, relative: string): string | null {
  const segments = folder === '' ? [] : folder.split('/');
  for (const segment of relative.split('/')) {
    if (segment === '..') {
      if (segments.length === 0) {
        return null;
      }
      segments.pop();
    } else if (segment !== '.' && segment !== '') {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

/** The path from `folder` to `path`: `../` up to their common folder, then down. */
function relativePath(folder: string, path: string): string {
  const from = folder === '' ? [] : folder.split('/');
  const to = path.split('/');
  let common = 0;
  while (
    common < from.length &&
    common < to.length - 1 &&
    comparable(from[common] ?? '') === comparable(to[common] ?? '')
  ) {
    common++;
  }
  return [...from.slice(common).map(() => '..'), ...to.slice(common)].join('/');
}

/**
 * The vault's files a link may lead to, by name, resolving a link's path as Obsidian does
 * (`MetadataCache.getLinkpathDest`): case and Unicode composition ignored, `.md` optional for a note.
 */
export class LinkTargets {
  private readonly byName = new Map<string, string[]>();
  private readonly byPath = new Map<string, string>();

  constructor(paths: Iterable<string>) {
    for (const path of paths) {
      const key = comparable(path);
      if (this.byPath.has(key)) {
        continue;
      }
      this.byPath.set(key, path);
      const name = comparable(nameOf(path));
      this.add(name, path);
      if (isNote(name)) {
        this.add(name.slice(0, -3), path);
      }
    }
  }

  private add(name: string, path: string): void {
    const paths = this.byName.get(name);
    if (paths === undefined) {
      this.byName.set(name, [path]);
    } else {
      paths.push(path);
    }
  }

  /** The file at the vault path `path`, `.md` optional; null when there is none. */
  exact(path: string): string | null {
    const key = comparable(path);
    return this.byPath.get(key) ?? this.byPath.get(`${key}.md`) ?? null;
  }

  /**
   * The file a link written `path` leads to from the note at `source`; null when none does (missing, or the note
   * itself). `/…` is a path from the vault's top and `./…` or `../…` one from the note's folder. Otherwise the file at
   * that path from the vault's top comes first, then the one at that path from the note's folder, then, of the files
   * whose path ends with it, those under the note's folder, the shortest path first (and then in code-unit order).
   */
  resolve(path: string, source: string): string | null {
    if (path === '') {
      return null;
    }
    const folder = folderOf(source);
    if (path.startsWith('/')) {
      return this.exact(path.slice(1));
    }
    if (path.startsWith('./') || path.startsWith('../')) {
      const target = joined(folder, path);
      return target === null ? null : this.exact(target);
    }
    const exact = this.exact(path) ?? (folder === '' ? null : this.exact(`${folder}/${path}`));
    if (exact !== null) {
      return exact;
    }
    const wanted = comparable(path);
    const candidates = (this.byName.get(comparable(nameOf(path))) ?? []).filter((candidate) => {
      const key = comparable(candidate);
      return key.endsWith(`/${wanted}`) || key.endsWith(`/${wanted}.md`);
    });
    const prefix = `${comparable(folder)}/`;
    const under = folder === '' ? [] : candidates.filter((candidate) => comparable(candidate).startsWith(prefix));
    const pool = under.length > 0 ? under : candidates;
    return [...pool].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))[0] ?? null;
  }

  /** The file a link in the form `relative` (`./…`, `../…`, or a Markdown path from the note's folder) leads to. */
  relative(path: string, source: string): string | null {
    const target = joined(folderOf(source), path);
    return target === null ? null : this.exact(target);
  }

  /** Every file, once, as the vault spells it. */
  files(): string[] {
    return [...this.byPath.values()];
  }
}

/**
 * The text a new link to `target` from the note at `source` is written with, as Obsidian writes it by default
 * ("shortest path when possible"): the file's name when that name leads to it from the note, else its path from the
 * vault's top; a note's without `.md`.
 */
export function linkText(target: string, source: string, targets: LinkTargets): string {
  const full = isNote(target) ? target.slice(0, -3) : target;
  const name = nameOf(full);
  return targets.resolve(name, source) === target ? name : full;
}

/**
 * What the files a link may lead to are named, compared as names are: the last segment of its path, from the note's
 * folder for a relative one; `''` when it names no file. A file whose name is not this cannot change where it leads.
 */
export function linkNameKey(path: string, source: string): string {
  const effective = path.startsWith('./') || path.startsWith('../') ? joined(folderOf(source), path) : path;
  return effective === null ? '' : comparable(nameOf(effective));
}

/** The keys a file answers to as a link's target: its name, and a note's also without `.md`. */
export function fileNameKeys(path: string): string[] {
  const name = comparable(nameOf(path));
  return isNote(name) ? [name, name.slice(0, -3)] : [name];
}

/** How far a backlink's context reaches on each side of its link before it is cut. */
export const CONTEXT_REACH = 120;

/** A link's context (FR-NO-12): its line, trimmed and cut around it when long, and where the link is in it. */
export interface LinkContext {
  /** The line's number in the note, from 1. */
  line: number;
  text: string;
  /** Where the link is in `text`: `[start, end)`. */
  start: number;
  end: number;
}

/**
 * The line a link is on, as its context in the backlinks of the note it leads to; and the same for anything else in a
 * note's text, such as a tag (UC-22).
 */
export function linkContext(text: string, link: Pick<NoteLink, 'start' | 'end'>): LinkContext {
  const lineStart = text.lastIndexOf('\n', link.start - 1) + 1;
  const newline = text.indexOf('\n', link.end);
  let lineEnd = newline === -1 ? text.length : newline;
  if (text[lineEnd - 1] === '\r') {
    lineEnd--;
  }
  const line = text.slice(0, lineStart).split('\n').length;
  let [from, to] = trimmedRange(text, lineStart, lineEnd);
  from = Math.min(from, link.start);
  to = Math.max(to, link.end);
  const cutBefore = link.start - from > CONTEXT_REACH;
  const cutAfter = to - link.end > CONTEXT_REACH;
  const start = cutBefore ? link.start - CONTEXT_REACH : from;
  const end = cutAfter ? link.end + CONTEXT_REACH : to;
  const before = cutBefore ? '…' : '';
  return {
    line,
    text: `${before}${text.slice(start, end)}${cutAfter ? '…' : ''}`,
    start: before.length + link.start - start,
    end: before.length + link.end - start,
  };
}

// Rewriting -------------------------------------------------------------------------------------------------------

/** A change to a note's text: `[start, end)` becomes `text`. */
export interface LinkEdit {
  start: number;
  end: number;
  text: string;
}

export interface LinkEditsInput {
  /** The note's text. */
  text: string;
  /** The note's path before the move and after it (the same when it does not move). */
  source: { before: string; after: string };
  /** The vault's files before the move, and after it. */
  before: LinkTargets;
  after: LinkTargets;
  /** Where each file that moves goes, by its path before. */
  moved: ReadonlyMap<string, string>;
}

/** How a link was written, which its rewrite keeps: by name, by path from the top, from the note, or from `/`. */
type LinkStyle = 'name' | 'path' | 'relative' | 'root';

function styleOf(link: NoteLink, before: LinkTargets, source: string): LinkStyle {
  if (link.path.startsWith('/')) {
    return 'root';
  }
  if (link.path.startsWith('./') || link.path.startsWith('../')) {
    return 'relative';
  }
  if (!link.path.includes('/')) {
    return 'name';
  }
  // A Markdown path that is not one from the vault's top is one from the note's folder.
  return link.syntax === 'markdown' && before.exact(link.path) === null && before.relative(link.path, source) !== null
    ? 'relative'
    : 'path';
}

/** Minimal escaping: what a Markdown link's bare path cannot hold as it is. */
function escapedMinimally(path: string): string {
  return path.replace(
    /[\s%()<>#]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/** Full escaping, for a path written with `%XX` already: as a URI's path, parentheses and `#` included. */
function escapedFully(path: string): string {
  return encodeURI(path).replace(/[()#?]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function written(link: NoteLink, path: string): string {
  if (link.syntax === 'wikilink' || link.angle) {
    return link.encoded ? escapedFully(path) : path;
  }
  return link.encoded ? escapedFully(path) : escapedMinimally(path);
}

/**
 * The edits that keep every link of a note leading to the same file once files move (UC-20 step 3, FR-NO-10): a link
 * whose file moved, or that the note's own move or another file's arrival would lead elsewhere, gets a new path in the
 * form it was written (a name while it is unique, a path from the top, or one from the note), its alias, heading and
 * escaping kept. Missing links, links to the note itself and links that still lead where they did are left alone.
 */
export function linkEdits({ text, source, before, after, moved }: LinkEditsInput): LinkEdit[] {
  const edits: LinkEdit[] = [];
  for (const link of parseLinks(text)) {
    const was = before.resolve(link.path, source.before);
    if (was === null) {
      continue;
    }
    const target = moved.get(was) ?? was;
    const style = styleOf(link, before, source.before);
    const leads = (path: string, form: LinkStyle) =>
      (form === 'relative' && !path.startsWith('./') && !path.startsWith('../')
        ? after.relative(path, source.after)
        : after.resolve(path, source.after)) === target;
    if (leads(link.path, style)) {
      continue;
    }
    const keepExtension = !isNote(target) || isNote(link.path);
    const full = keepExtension ? target : target.slice(0, -3);
    let relative = relativePath(folderOf(source.after), full);
    if (link.path.startsWith('./') && !relative.startsWith('../')) {
      relative = `./${relative}`;
    }
    const forms: [string, LinkStyle][] =
      style === 'root'
        ? [[`/${full}`, 'root']]
        : style === 'relative'
          ? [
              [relative, 'relative'],
              [full, 'path'],
            ]
          : style === 'path'
            ? [
                [full, 'path'],
                [relative, 'relative'],
              ]
            : [
                [nameOf(full), 'name'],
                [full, 'path'],
                [relative, 'relative'],
              ];
    const [path] = forms.find(([candidate, form]) => leads(candidate, form)) ?? forms[0] ?? [full];
    edits.push({ start: link.pathStart, end: link.pathEnd, text: written(link, path) });
  }
  return edits;
}

/** `text` with `edits` made, each on its own range of the text as it was. */
export function applyLinkEdits(text: string, edits: readonly LinkEdit[]): string {
  let result = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}
