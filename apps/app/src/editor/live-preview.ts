import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNodeRef } from '@lezer/common';

import { embedKindOf } from '@mosaic/core';

import type { Theme } from '../theme/theme';
import { diagramTheme } from './diagram-preview';
import { mountEmbed, type EmbedFiles, type MountedEmbed } from './embeds';
import { linkSpanning, noteLinks, shownEmbedTarget } from './wiki-links';

// Live preview (FR-NO-04): Markdown's formatting shows as it is typed, and its marks (`**`, `#`, `>`, a link's brackets
// and address) are hidden on every line but those holding the cursor or the selection, where the Markdown shows as
// typed so it can be edited; a wikilink (UC-21) shows as its target or its alias, and an embed of an image or a PDF of
// the vault (UC-23) as the file itself, drawn from the vault's bytes. The file is never changed by it: these are
// decorations of the view only.

const HIDE = Decoration.replace({});

/** The classes the formatting of each kind of text gets. */
const MARKS: Readonly<Record<string, Decoration>> = {
  StrongEmphasis: Decoration.mark({ class: 'cm-md-strong' }),
  Emphasis: Decoration.mark({ class: 'cm-md-em' }),
  Strikethrough: Decoration.mark({ class: 'cm-md-strike' }),
  InlineCode: Decoration.mark({ class: 'cm-md-code' }),
  Link: Decoration.mark({ class: 'cm-md-link' }),
};

const HEADINGS = [1, 2, 3, 4, 5, 6].map((level) => Decoration.mark({ class: `cm-md-h${String(level)}` }));
const QUOTE = Decoration.mark({ class: 'cm-md-quote' });

/** What each embed shown in place holds, to let it go when CodeMirror takes the widget away. */
const mounted = new WeakMap<HTMLElement, MountedEmbed>();

/**
 * An image, a PDF or a drawing's preview of the vault in place of its embed (UC-23 step 3, UC-26 step 3), kept while the
 * same file shows there in the same theme. The vault's files given anew (a drawing changed) show it again.
 */
class EmbedWidget extends WidgetType {
  constructor(
    readonly path: string,
    readonly files: EmbedFiles,
    readonly theme: Theme,
  ) {
    super();
  }

  override eq(other: EmbedWidget): boolean {
    return other.path === this.path && other.files === this.files && other.theme === this.theme;
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('span');
    host.className = 'cm-embed';
    const shown = mountEmbed(host, this.path, this.files, { theme: this.theme });
    mounted.set(host, shown);
    // Its height is known once the file shows.
    void shown.ready.then(() => {
      view.requestMeasure();
    });
    return host;
  }

  override destroy(dom: HTMLElement): void {
    mounted.get(dom)?.destroy();
    mounted.delete(dom);
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** The numbers of the lines the selection touches, where marks show. */
function activeLines(state: EditorState): Set<number> {
  const active = new Set<number>();
  for (const range of state.selection.ranges) {
    for (let line = state.doc.lineAt(range.from).number; line <= state.doc.lineAt(range.to).number; line++) {
      active.add(line);
    }
  }
  return active;
}

/** The range a mark hides: with the space after it, for a heading's `#` and a quote's `>`. */
function hiddenRange(state: EditorState, node: SyntaxNodeRef): { from: number; to: number } | null {
  const parent = node.node.parent?.name ?? '';
  switch (node.name) {
    case 'HeaderMark':
      if (!parent.startsWith('ATXHeading')) {
        return null;
      }
      return { from: node.from, to: state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to };
    case 'QuoteMark':
      return { from: node.from, to: state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to };
    case 'EmphasisMark':
    case 'StrikethroughMark':
      return node;
    case 'CodeMark':
      return parent === 'InlineCode' ? node : null;
    case 'LinkMark':
      return parent === 'Autolink' ? node : null;
    default:
      return null;
  }
}

/** A link's hidden parts: its opening bracket, and everything from its closing one on (the address and title). */
function hiddenLinkRanges(node: SyntaxNodeRef): { from: number; to: number }[] {
  const marks = node.node.getChildren('LinkMark');
  const open = marks[0];
  const close = marks[1];
  if (open === undefined || close === undefined) {
    return [];
  }
  return [
    { from: open.from, to: open.to },
    { from: close.from, to: node.to },
  ];
}

/**
 * A wikilink's hidden parts (UC-21): its `[[` (or `![[`) and `]]`, and, when it has an alias, the target and the `|`
 * before it, so `[[Note#Heading|alias]]` reads as its alias, as in Obsidian.
 */
function hiddenWikiLinkRanges(state: EditorState, node: SyntaxNodeRef): { from: number; to: number }[] {
  const marks = node.node.getChildren('WikiLinkMark');
  const open = marks[0];
  const close = marks[1];
  if (open === undefined || close === undefined) {
    return [];
  }
  const inner = state.sliceDoc(open.to, close.from);
  const pipe = inner.indexOf('|');
  return [
    { from: open.from, to: pipe === -1 ? open.to : open.to + pipe + 1 },
    { from: close.from, to: close.to },
  ];
}

/** The embed at a `WikiLink` node shown in place, or null. */
function embedAt(state: EditorState, node: SyntaxNodeRef): Range<Decoration> | null {
  const config = state.facet(noteLinks);
  const link = config?.files === undefined ? null : linkSpanning(state, node.from, node.to);
  const target = config === null || link === null ? null : shownEmbedTarget(config, link);
  return target === null || config?.files === undefined
    ? null
    : Decoration.replace({
        // Only a drawing is drawn in the theme's colors: an image or a PDF stays as it is when the theme switches.
        widget: new EmbedWidget(
          target,
          config.files,
          embedKindOf(target) === 'drawing' ? state.facet(diagramTheme) : 'light',
        ),
      }).range(node.from, node.to);
}

function decorations(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(state);
  const tree = ensureSyntaxTree(state, view.viewport.to, 50) ?? syntaxTree(state);
  const ranges: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        const heading = /^ATXHeading([1-6])$/u.exec(node.name);
        if (heading !== null) {
          const mark = HEADINGS[Number(heading[1]) - 1];
          if (mark !== undefined && node.to > node.from) {
            ranges.push(mark.range(node.from, node.to));
          }
        } else if (node.name === 'Blockquote' && node.to > node.from) {
          ranges.push(QUOTE.range(node.from, node.to));
        }
        const mark = MARKS[node.name];
        if (mark !== undefined && node.to > node.from) {
          ranges.push(mark.range(node.from, node.to));
        }
        const embed =
          node.name === 'WikiLink' && !active.has(state.doc.lineAt(node.from).number) ? embedAt(state, node) : null;
        if (embed !== null) {
          // The file shows in place of the whole embed: nothing in it is hidden or marked.
          ranges.push(embed);
          return false;
        }
        const hidden =
          node.name === 'Link'
            ? hiddenLinkRanges(node)
            : node.name === 'WikiLink'
              ? hiddenWikiLinkRanges(state, node)
              : [hiddenRange(state, node)];
        for (const range of hidden) {
          // A plugin may not hide a line break: a mark spanning lines stays.
          const line = range === null ? null : state.doc.lineAt(range.from);
          if (
            range !== null &&
            line !== null &&
            range.to > range.from &&
            range.to <= line.to &&
            !active.has(line.number)
          ) {
            ranges.push(HIDE.range(range.from, range.to));
          }
        }
        return undefined;
      },
    });
  }
  return Decoration.set(ranges, true);
}

/** The live preview's decorations, made again when the text, the selection, the viewport or the parse changes. */
export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = decorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.startState.facet(noteLinks) !== update.state.facet(noteLinks) ||
        update.startState.facet(diagramTheme) !== update.state.facet(diagramTheme) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = decorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
