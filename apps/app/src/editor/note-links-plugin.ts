import { noteForLink, parseLinks, type LinkTargets, type NoteLink } from '@mosaic/core';
import type { Link, Parent, PhrasingContent, Root, RootContent, Text } from 'mdast';

// Read mode's links between notes (UC-21, FR-NO-11): `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `![[file]]` and
// Markdown links to the vault's files become links the app follows itself: an `a` element with no address (so nothing
// in the note can make the page go anywhere, NFR-19), the link's target and heading in data attributes, focusable and
// read as a link. Where the vault holds nothing at the target, the link says it is missing (AF-01).
//
// Which `[[…]]` is a link is the core's to say (`parseLinks`): not in code, not escaped, as Obsidian reads them. Each is
// found in the text node at its place in the source.

/** What read mode resolves links against: the note's path and the vault's files. */
export interface ReadModeLinks {
  source: string;
  targets: LinkTargets;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

interface Properties {
  className: string[];
  dataNoteLink: string;
  dataNoteSubpath?: string;
  role: 'link';
  tabIndex: 0;
  ariaLabel?: string;
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The attributes of a link to `path` (`''`: this note) and `subpath`, marked missing when nothing is there. */
function properties(
  links: ReadModeLinks | null,
  path: string,
  subpath: string | null,
  embed: boolean,
  text: string,
): Properties {
  const missing = links !== null && path !== '' && links.targets.resolve(path, links.source) === null;
  const className = ['note-link', ...(embed ? ['note-embed'] : []), ...(missing ? ['note-link-missing'] : [])];
  return {
    className,
    dataNoteLink: path,
    ...(subpath === null ? {} : { dataNoteSubpath: subpath }),
    role: 'link',
    tabIndex: 0,
    ...(missing
      ? {
          ariaLabel: `${text} (${
            noteForLink(path, links.source) === null ? 'not in the vault' : 'no note yet: follow it to create it'
          })`,
        }
      : {}),
  };
}

/** What a wikilink shows: its alias, else its target and heading as Obsidian shows them (`Note > Heading`). */
function shownText(link: NoteLink): string {
  if (link.display !== null && link.display.trim() !== '') {
    return link.display;
  }
  const heading = link.subpath?.replace(/^#/u, '').split('#').join(' > ') ?? '';
  return link.path === '' ? heading : heading === '' ? link.path : `${link.path} > ${heading}`;
}

function wikiLinkNode(links: ReadModeLinks | null, link: NoteLink): PhrasingContent {
  const text = shownText(link);
  return {
    type: 'link',
    url: '',
    children: [{ type: 'text', value: text }],
    data: { hName: 'a', hProperties: { ...properties(links, link.path, link.subpath, link.embed, text) } },
  };
}

/** Splits a text node at the wikilinks found in its part of the source. */
function splitText(node: Text, source: string, wikilinks: readonly NoteLink[], links: ReadModeLinks | null) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    return [node];
  }
  const parts: PhrasingContent[] = [];
  let cursor = 0;
  for (const link of wikilinks.filter((each) => each.start >= start && each.end <= end)) {
    // The text holds the link as written, but for a table's escaped pipe, which Markdown unescapes.
    const raw = source.slice(link.start, link.end);
    let at = node.value.indexOf(raw, cursor);
    let length = raw.length;
    if (at === -1) {
      const unescaped = raw.replace('\\|', '|');
      at = node.value.indexOf(unescaped, cursor);
      length = unescaped.length;
    }
    if (at === -1) {
      continue;
    }
    if (at > cursor) {
      parts.push({ type: 'text', value: node.value.slice(cursor, at) });
    }
    parts.push(wikiLinkNode(links, link));
    cursor = at + length;
  }
  if (parts.length === 0) {
    return [node];
  }
  if (cursor < node.value.length) {
    parts.push({ type: 'text', value: node.value.slice(cursor) });
  }
  return parts;
}

/** A Markdown link to a file of the vault (no scheme, not into the note) as a link the app follows. */
function noteLink(node: Link, links: ReadModeLinks | null): void {
  const hash = node.url.indexOf('#');
  const path = decoded(hash === -1 ? node.url : node.url.slice(0, hash));
  const subpath = hash === -1 ? null : decoded(node.url.slice(hash));
  const text = node.children.map((child) => ('value' in child ? child.value : '')).join('');
  node.url = '';
  node.data = { ...node.data, hName: 'a', hProperties: { ...properties(links, path, subpath, false, text) } };
}

function visit(parent: Parent, source: string, wikilinks: readonly NoteLink[], links: ReadModeLinks | null): void {
  const children: RootContent[] = [];
  for (const child of parent.children) {
    if (child.type === 'text') {
      children.push(...splitText(child, source, wikilinks, links));
      continue;
    }
    if (child.type === 'link' && child.url !== '' && !SCHEME.test(child.url) && !child.url.startsWith('#')) {
      noteLink(child, links);
    }
    if ('children' in child) {
      visit(child, source, wikilinks, links);
    }
    children.push(child);
  }
  parent.children = children;
}

/** The remark plugin: links between notes as above, resolved against `links` when given. */
export function remarkNoteLinks(links: ReadModeLinks | null = null) {
  return (tree: Root, file: { toString(): string }): void => {
    const source = file.toString();
    visit(
      tree,
      source,
      parseLinks(source).filter((link) => link.syntax === 'wikilink'),
      links,
    );
  };
}
