import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { Facet, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { MarkdownConfig } from '@lezer/markdown';
import {
  embedKindOf,
  headingLinkText,
  isNotePath,
  linkText,
  noteForLink,
  noteHeadings,
  noteTitle,
  parseAddressLinks,
  parseLinks,
  taskIdOfLink,
  type LinkTargets,
  type NoteHeading,
  type NoteLink,
} from '@mosaic/core';

import type { EmbedFiles } from './embeds';

// Links between notes in the editor (UC-21): Obsidian's `[[…]]` as a node of the Markdown tree, the suggestions typing
// `[[` opens (step 1), links marked as leading to a note or to none (AF-01), and following them (step 3).

/** What the editor knows of the vault to suggest, mark and follow links. */
export interface NoteLinksConfig {
  /** The open note's path: links are resolved from it. */
  source: string;
  /** The vault's files, as links lead to them. */
  targets: LinkTargets;
  /** The headings of the note at a vault path, for `[[Note#`. */
  headings: (path: string) => Promise<NoteHeading[]>;
  /** Follows a link: opens its note at its heading, or offers to create it. */
  follow: (link: { path: string; subpath: string | null }) => void;
  /** Whether the editor is in live preview, where a plain click on a link off the line being edited follows it. */
  livePreview: boolean;
  /** The vault's files, which live preview shows embedded images and PDFs from (UC-23); none shows none. */
  files?: EmbedFiles;
  /** Opens the task a link names, `mosaic://task/<id>` (UC-37: a checklist line turned into a task); none opens none. */
  openTask?: (id: string) => void;
}

/** The kinds of file an embed shows in place: images and PDFs (UC-23), and drawings' previews (UC-26). */
const SHOWN_IN_PLACE = new Set(['image', 'pdf', 'drawing']);

/**
 * The file an embed at `link` shows in place in live preview (UC-23 step 3, UC-26 step 3): an image, a PDF or a drawing
 * of the vault; null for any other link, which shows as a link (AF-03).
 */
export function shownEmbedTarget(config: NoteLinksConfig, link: Pick<NoteLink, 'embed' | 'path'>): string | null {
  if (!config.livePreview || config.files === undefined || !link.embed || link.path === '') {
    return null;
  }
  const target = config.targets.resolve(link.path, config.source);
  return target !== null && SHOWN_IN_PLACE.has(embedKindOf(target)) ? target : null;
}

/** The link settings of an editor; none means links are plain text. */
export const noteLinks = Facet.define<NoteLinksConfig, NoteLinksConfig | null>({
  combine: (values) => values[values.length - 1] ?? null,
});

const OPEN = '['.charCodeAt(0);
const CLOSE = ']'.charCodeAt(0);
const BANG = '!'.charCodeAt(0);
const NEWLINE = '\n'.charCodeAt(0);

/**
 * `[[…]]` and `![[…]]` as one inline node, `WikiLink`, with its two `WikiLinkMark`s, parsed before Markdown's links so
 * `[[Note]]` is never read as a link `[Note]` in brackets. Escapes and code spans come first, as for any inline.
 */
export const wikiLinkSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'WikiLink' }, { name: 'WikiLinkMark' }],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        const embed = next === BANG;
        const open = embed ? pos + 1 : pos;
        if ((embed ? cx.char(pos + 1) : next) !== OPEN || cx.char(open + 1) !== OPEN) {
          return -1;
        }
        for (let at = open + 2; at < cx.end; at++) {
          const char = cx.char(at);
          if (char === NEWLINE || char === OPEN) {
            return -1;
          }
          if (char === CLOSE) {
            if (cx.char(at + 1) !== CLOSE || at === open + 2) {
              return -1;
            }
            const end = at + 2;
            return cx.addElement(
              cx.elt('WikiLink', pos, end, [cx.elt('WikiLinkMark', pos, open + 2), cx.elt('WikiLinkMark', at, end)]),
            );
          }
        }
        return -1;
      },
    },
  ],
};

const CODE_NODES = new Set(['InlineCode', 'CodeText', 'FencedCode', 'CodeBlock', 'CodeMark', 'CodeInfo']);

function inCode(state: EditorState, pos: number): boolean {
  for (
    let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(pos, -1);
    node;
    node = node.parent
  ) {
    if (CODE_NODES.has(node.name)) {
      return true;
    }
  }
  return false;
}

/** Writes `text` and the link's closing `]]` (unless it is there already), leaving the cursor after it. */
function closing(text: string) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const closed = view.state.sliceDoc(to, to + 2) === ']]';
    view.dispatch({
      changes: { from, to, insert: closed ? text : `${text}]]` },
      selection: { anchor: from + text.length + 2 },
      userEvent: 'input.complete',
    });
  };
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function folderOf(path: string): string | undefined {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : undefined;
}

/** How well a file matches what was typed: its name starting with it, holding it, or its path holding it; else null. */
function rank(path: string, title: string, query: string): number | null {
  const name = title.toLowerCase();
  if (query.includes('/')) {
    return path.toLowerCase().includes(query) ? 2 : null;
  }
  return name.startsWith(query) ? 0 : name.includes(query) ? 1 : null;
}

const MOST_SUGGESTIONS = 100;

function fileOptions(config: NoteLinksConfig, query: string, embed: boolean): Completion[] {
  const wanted = query.trim().toLowerCase();
  return config.targets
    .files()
    .filter((path) => embed || isNotePath(path))
    .flatMap((path) => {
      const title = isNotePath(path) ? noteTitle(path) : nameOf(path);
      const score = rank(path, title, wanted);
      return score === null ? [] : [{ path, title, score }];
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.title.length - b.title.length ||
        a.title.localeCompare(b.title) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )
    .slice(0, MOST_SUGGESTIONS)
    .map(({ path, title }) => ({
      label: title,
      detail: folderOf(path),
      type: 'file',
      apply: closing(linkText(path, config.source, config.targets)),
    }));
}

function headingOptions(headings: readonly NoteHeading[], query: string): Completion[] {
  const wanted = query.trim().toLowerCase();
  return headings
    .filter((heading) => heading.text.toLowerCase().includes(wanted))
    .map((heading) => ({
      label: heading.text,
      detail: `H${String(heading.level)}`,
      type: 'heading',
      apply: closing(headingLinkText(heading.text)),
    }));
}

/**
 * Suggestions while a link is typed (UC-21 step 1): after `[[`, the vault's notes by name (after `![[`, every file),
 * each written as the shortest text that leads to it from this note, as Obsidian writes it; after `[[Note#`, the
 * headings of that note (of this one for `[[#`). After `|` comes an alias, which is the User's own.
 */
export async function wikiLinkCompletions(context: CompletionContext): Promise<CompletionResult | null> {
  const config = context.state.facet(noteLinks);
  if (config === null) {
    return null;
  }
  const line = context.state.doc.lineAt(context.pos);
  const typed = /(!?)\[\[([^[\]|\n]*)$/u.exec(line.text.slice(0, context.pos - line.from));
  if (typed === null || inCode(context.state, context.pos)) {
    return null;
  }
  const query = typed[2] ?? '';
  const hash = query.indexOf('#');
  if (hash === -1) {
    return { from: context.pos - query.length, options: fileOptions(config, query, typed[1] === '!'), filter: false };
  }
  const note = query.slice(0, hash);
  const heading = query.slice(query.lastIndexOf('#') + 1);
  let headings: NoteHeading[];
  if (note.trim() === '') {
    headings = noteHeadings(context.state.doc.toString());
  } else {
    const target = config.targets.resolve(note.trim(), config.source);
    if (target === null || !isNotePath(target)) {
      return null;
    }
    headings = await config.headings(target);
  }
  return { from: context.pos - heading.length, options: headingOptions(headings, heading), filter: false };
}

/** The links of the editor's text, read once per version of it. */
const parsed = new WeakMap<EditorState['doc'], NoteLink[]>();

function linksOf(state: EditorState): NoteLink[] {
  let links = parsed.get(state.doc);
  if (links === undefined) {
    links = parseLinks(state.doc.toString());
    parsed.set(state.doc, links);
  }
  return links;
}

/** The links to tasks of the editor's text (UC-37), read once per version of it: where each is, and its task. */
const taskLinksRead = new WeakMap<EditorState['doc'], { start: number; end: number; taskId: string }[]>();

function taskLinksOf(state: EditorState): { start: number; end: number; taskId: string }[] {
  let links = taskLinksRead.get(state.doc);
  if (links === undefined) {
    links = parseAddressLinks(state.doc.toString()).flatMap(({ start, end, address }) => {
      const taskId = taskIdOfLink(address);
      return taskId === null ? [] : [{ start, end, taskId }];
    });
    taskLinksRead.set(state.doc, links);
  }
  return links;
}

/** The task the link at `pos` leads to, if it is a link to a task. */
function taskAt(state: EditorState, pos: number): string | null {
  return taskLinksOf(state).find((link) => pos >= link.start && pos <= link.end)?.taskId ?? null;
}

/** The link spanning `from` to `to` in the text, as the core reads it, if any. */
export function linkSpanning(state: EditorState, from: number, to: number): NoteLink | null {
  return linksOf(state).find((link) => link.start <= from && link.end >= to) ?? null;
}

/** The link at `pos` in the text, if any. */
function linkAt(state: EditorState, pos: number): NoteLink | null {
  return linksOf(state).find((link) => pos >= link.start && pos <= link.end) ?? null;
}

/** Where a link leads: the file, the note itself for `[[#Heading]]`, or null when nothing does. */
function targetOf(config: NoteLinksConfig, path: string): string | null {
  return path === '' ? config.source : config.targets.resolve(path, config.source);
}

const FOLLOW_KEYS = 'Ctrl+click or Alt+Enter';

function titleOf(config: NoteLinksConfig, path: string, target: string | null): string {
  if (target !== null) {
    return `${target}: ${FOLLOW_KEYS} to open it`;
  }
  return noteForLink(path, config.source) === null
    ? `“${path}” is not in the vault`
    : `No note “${path}” yet: ${FOLLOW_KEYS} to create it`;
}

/** A link to a task (UC-37), marked as one, saying how to open it. */
const TASK_LINK_MARK = Decoration.mark({
  class: 'cm-task-link',
  attributes: { title: `A task: ${FOLLOW_KEYS} to open it` },
});

function linkMark(config: NoteLinksConfig, path: string): Decoration {
  const target = targetOf(config, path);
  return Decoration.mark({
    class: target === null ? 'cm-wikilink cm-wikilink-missing' : 'cm-wikilink',
    attributes: { title: titleOf(config, path, target) },
  });
}

function decorations(view: EditorView): DecorationSet {
  const { state } = view;
  const config = state.facet(noteLinks);
  if (config === null) {
    return Decoration.none;
  }
  const links = linksOf(state);
  const ranges: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'WikiLink' && node.name !== 'Link') {
          return;
        }
        const marks = node.node.getChildren(node.name === 'WikiLink' ? 'WikiLinkMark' : 'LinkMark');
        const open = marks[0];
        const close = marks[1];
        const link = links.find((each) => each.start <= node.from && each.end >= node.to);
        if (open === undefined || close === undefined || close.from <= open.to) {
          return;
        }
        if (link !== undefined) {
          ranges.push(linkMark(config, link.path).range(open.to, close.from));
        } else if (config.openTask !== undefined && node.name === 'Link' && taskAt(state, node.from) !== null) {
          ranges.push(TASK_LINK_MARK.range(open.to, close.from));
        }
      },
    });
  }
  return Decoration.set(ranges, true);
}

/** Marks each link to a note or file as leading to it, or as missing (AF-01), saying how to follow it. */
export const wikiLinkDecorations = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = decorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.startState.facet(noteLinks) !== update.state.facet(noteLinks) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = decorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function lineIsEdited(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos).number;
  return state.selection.ranges.some(
    (range) => state.doc.lineAt(range.from).number <= line && state.doc.lineAt(range.to).number >= line,
  );
}

/**
 * Follows the link at `pos`, as a click there does (step 3): with Ctrl or Cmd held, or in live preview on a line not
 * being edited, where the link shows as one. Answers whether it did.
 */
export function followLinkAt(view: EditorView, pos: number, modifier: boolean): boolean {
  const config = view.state.facet(noteLinks);
  const link = config === null ? null : linkAt(view.state, pos);
  const task = config?.openTask === undefined || link !== null ? null : taskAt(view.state, pos);
  if (config === null || (link === null && task === null)) {
    return false;
  }
  if (!modifier && !(config.livePreview && !lineIsEdited(view.state, pos))) {
    return false;
  }
  if (link === null) {
    // A link to a task (UC-37) opens the task.
    config.openTask?.(task ?? '');
    return true;
  }
  const shown = modifier ? null : shownEmbedTarget(config, link);
  if (shown !== null && embedKindOf(shown) !== 'drawing') {
    // An image or a PDF shown in place: a click goes to the text, as on the file shown. A drawing's preview opens it
    // (UC-26 step 3).
    return false;
  }
  config.follow({ path: link.path, subpath: link.subpath });
  return true;
}

/** Following links by mouse (a click, see `followLinkAt`) and by keyboard (Alt+Enter on the link at the cursor). */
export const followLinks = [
  EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0) {
        return false;
      }
      // A file shown in place (an image, a PDF, a drawing's preview) has no text under it: its own place is the link's.
      const shown = event.target instanceof Element ? event.target.closest('.cm-embed') : null;
      const pos = shown === null ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : view.posAtDOM(shown);
      if (pos === null || !followLinkAt(view, pos, event.ctrlKey || event.metaKey)) {
        return false;
      }
      // The cursor stays where it was: the click was on a link, not into the text.
      event.preventDefault();
      return true;
    },
  }),
  keymap.of([
    {
      key: 'Alt-Enter',
      run: (view) => followLinkAt(view, view.state.selection.main.head, true),
    },
  ]),
];
