import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNodeRef } from '@lezer/common';

// Live preview (FR-NO-04): Markdown's formatting shows as it is typed, and its marks (`**`, `#`, `>`, a link's brackets
// and address) are hidden on every line but those holding the cursor or the selection, where the Markdown shows as
// typed so it can be edited; a wikilink (UC-21) shows as its target or its alias. The file is never changed by it: these
// are decorations of the view only.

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
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = decorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
