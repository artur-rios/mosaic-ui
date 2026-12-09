import {
  checklistLines,
  embedKindOf,
  noteForLink,
  parseLinks,
  parseTags,
  taskIdOfLink,
  type ChecklistLine,
  type LinkTargets,
  type NoteLink,
  type NoteTagMention,
} from '@mosaic/core';
import type { Link, ListItem, Parent, PhrasingContent, Root, RootContent, Text } from 'mdast';

// Read mode's links between notes (UC-21, FR-NO-11): `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `![[file]]` and
// Markdown links to the vault's files become links the app follows itself: an `a` element with no address (so nothing
// in the note can make the page go anywhere, NFR-19), the link's target and heading in data attributes, focusable and
// read as a link. Where the vault holds nothing at the target, the link says it is missing (AF-01).
//
// Which `[[…]]` is a link is the core's to say (`parseLinks`): not in code, not escaped, as Obsidian reads them. Each is
// found in the text node at its place in the source.
//
// An embed of an image or a PDF of the vault (UC-23 step 3) is a `mosaic-embed` element naming the file it shows, which
// read mode draws from the vault's bytes (./render-markdown.tsx); an embed of another file stays a link, which opens it
// with the system (AF-03).
//
// Tags (UC-22, FR-NO-13) are found the same way (`parseTags`) and shown as links the app follows to the notes with the
// tag: no address either, the tag in a data attribute. A tag in the text of a link stays text.
//
// A link to a task, `mosaic://task/<id>` (UC-37: a checklist line turned into one), is a link the app follows to the
// task, its id in a data attribute and no address; and, where read mode is given the way, each unticked checklist line
// the core reads (`checklistLines`) offers Make a task, a button naming its line (from 0) in a data attribute.

/** What read mode resolves links against: the note's path and the vault's files. */
export interface ReadModeLinks {
  source: string;
  targets: LinkTargets;
  /** Whether each unticked checklist line offers Make a task (UC-37 step 1). */
  makeTasks?: boolean;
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

/** The tag name of an embed shown in place: read mode's renderer gives it its component. */
export const EMBED_ELEMENT = 'mosaic-embed';

function wikiLinkNode(links: ReadModeLinks | null, link: NoteLink): PhrasingContent {
  const text = shownText(link);
  const target =
    links === null || !link.embed || link.path === '' ? null : links.targets.resolve(link.path, links.source);
  const kind = target === null ? null : embedKindOf(target);
  if (target !== null && (kind === 'image' || kind === 'pdf' || kind === 'drawing')) {
    const name = target.slice(target.lastIndexOf('/') + 1);
    return {
      type: 'link',
      url: '',
      children: [{ type: 'text', value: name }],
      data: {
        hName: EMBED_ELEMENT,
        // A drawing's preview is a link to it: following it opens the drawing (UC-26 step 3).
        hProperties:
          kind === 'drawing'
            ? {
                dataEmbedPath: target,
                dataNoteLink: target,
                role: 'link',
                tabIndex: 0,
                ariaLabel: `Open the drawing ${name}`,
              }
            : { dataEmbedPath: target },
      },
    };
  }
  return {
    type: 'link',
    url: '',
    children: [{ type: 'text', value: text }],
    data: { hName: 'a', hProperties: { ...properties(links, link.path, link.subpath, link.embed, text) } },
  };
}

function tagNode(tag: NoteTagMention): PhrasingContent {
  return {
    type: 'link',
    url: '',
    children: [{ type: 'text', value: `#${tag.tag}` }],
    data: {
      hName: 'a',
      hProperties: { className: ['note-tag'], dataNoteTag: tag.tag, role: 'link', tabIndex: 0 },
    },
  };
}

/** A wikilink or a tag of the source, and what it shows as. */
interface Inline {
  start: number;
  end: number;
  node: () => PhrasingContent;
}

/** Splits a text node at the wikilinks and tags found in its part of the source. */
function splitText(node: Text, source: string, inlines: readonly Inline[]) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    return [node];
  }
  const parts: PhrasingContent[] = [];
  let cursor = 0;
  for (const inline of inlines.filter((each) => each.start >= start && each.end <= end)) {
    // The text holds the link as written, but for a table's escaped pipe, which Markdown unescapes.
    const raw = source.slice(inline.start, inline.end);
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
    parts.push(inline.node());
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

/** A link to a task (UC-37) as a link the app follows to it. */
function taskLink(node: Link, taskId: string): void {
  node.url = '';
  node.data = {
    ...node.data,
    hName: 'a',
    hProperties: { className: ['note-task-link'], dataTaskLink: taskId, role: 'link', tabIndex: 0 },
  };
}

/** Make a task, after the text of the unticked checklist line `line` (UC-37 step 1). */
function makeTaskButton(item: ListItem, line: ChecklistLine): void {
  const button: Text = {
    type: 'text',
    value: 'Make a task',
    data: {
      hName: 'button',
      hProperties: {
        type: 'button',
        className: ['note-make-task'],
        dataChecklistLine: line.line,
        ariaLabel: `Make a task of “${line.text}”`,
      },
    },
  };
  const first = item.children[0];
  if (first?.type === 'paragraph') {
    first.children.push(button);
  } else {
    item.children.push({ type: 'paragraph', children: [button] });
  }
}

interface Found {
  wikilinks: readonly Inline[];
  tags: readonly Inline[];
  /** The unticked checklist lines that offer Make a task, by their line from 0; none when read mode offers none. */
  checklist: ReadonlyMap<number, ChecklistLine>;
}

function visit(parent: Parent, source: string, found: Found, links: ReadModeLinks | null, inLink: boolean): void {
  const children: RootContent[] = [];
  for (const child of parent.children) {
    if (child.type === 'text') {
      const inlines = inLink ? found.wikilinks : [...found.wikilinks, ...found.tags].sort((a, b) => a.start - b.start);
      children.push(...splitText(child, source, inlines));
      continue;
    }
    const taskId = child.type === 'link' ? taskIdOfLink(child.url) : null;
    if (child.type === 'link' && taskId !== null) {
      taskLink(child, taskId);
    } else if (child.type === 'link' && child.url !== '' && !SCHEME.test(child.url) && !child.url.startsWith('#')) {
      noteLink(child, links);
    }
    if ('children' in child) {
      visit(child, source, found, links, inLink || child.type === 'link' || child.type === 'linkReference');
    }
    const line =
      child.type === 'listItem' && child.checked === false && child.position !== undefined
        ? found.checklist.get(child.position.start.line - 1)
        : undefined;
    if (child.type === 'listItem' && line !== undefined) {
      makeTaskButton(child, line);
    }
    children.push(child);
  }
  parent.children = children;
}

/** The remark plugin: links between notes and tags as above, links resolved against `links` when given. */
export function remarkNoteLinks(links: ReadModeLinks | null = null) {
  return (tree: Root, file: { toString(): string }): void => {
    const source = file.toString();
    const found: Found = {
      wikilinks: parseLinks(source)
        .filter((link) => link.syntax === 'wikilink')
        .map((link) => ({ start: link.start, end: link.end, node: () => wikiLinkNode(links, link) })),
      tags: parseTags(source).map((tag) => ({ start: tag.start, end: tag.end, node: () => tagNode(tag) })),
      checklist:
        links?.makeTasks === true ? new Map(checklistLines(source).map((line) => [line.line, line])) : new Map(),
    };
    visit(tree, source, found, links, false);
  };
}
