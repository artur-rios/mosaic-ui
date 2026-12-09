import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { Facet, StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

import { DIAGRAM_EDIT_DELAY_MS, isMermaidInfo, mountDiagram, type ShownDiagram } from '../diagrams/diagram-view';
import type { Theme } from '../theme/theme';

// Mermaid diagrams in live preview (UC-25, FR-DG-01): a ```mermaid block shows as its diagram in place of its lines
// while the cursor is elsewhere, in the theme's colors. With the cursor or the selection in it, its text shows as typed,
// to be edited, with the diagram below it, drawn again as the typing pauses (step 3); a block not closed yet, being
// typed, shows the same way. An invalid diagram shows its error in the same place (AF-01). A block inside a quote keeps
// its text here (its `>` marks are on every line); read mode draws it. The file is never changed: these are decorations
// of the view only, made from the parsed Markdown, so a block reaching over lines can be replaced (a plugin may not).
// A diagram drawn offers its export (UC-27) when the editor is given a way to export it (diagramExport).

/** The theme diagrams are drawn in (AF-02): the editor is reconfigured with the new one when it switches. */
export const diagramTheme = Facet.define<Theme, Theme>({ combine: (themes) => themes[0] ?? 'light' });

/**
 * How a diagram is exported (UC-27 step 1), given its text: each diagram drawn offers it, none when it is null (the
 * default).
 */
export const diagramExport = Facet.define<((source: string) => void) | null, ((source: string) => void) | null>({
  combine: (handlers) => handlers.find((handler) => handler !== null) ?? null,
});

/** What each diagram shown holds, to update it in place and let it go when CodeMirror takes the widget away. */
const mounted = new WeakMap<HTMLElement, ShownDiagram>();

/** The heights diagrams were last shown at, by their text, so CodeMirror can place what is around them. */
const heights = new Map<string, number>();
const HEIGHTS_KEPT = 200;

function remember(source: string, height: number): void {
  heights.delete(source);
  heights.set(source, height);
  if (heights.size > HEIGHTS_KEPT) {
    const oldest = heights.keys().next().value;
    if (oldest !== undefined) {
      heights.delete(oldest);
    }
  }
}

class DiagramWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly theme: Theme,
    /** Shown below the block's text, being edited, rather than in its place. */
    readonly below: boolean,
  ) {
    super();
  }

  override eq(other: DiagramWidget): boolean {
    return other.source === this.source && other.theme === this.theme && other.below === this.below;
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('div');
    host.className = this.below ? 'cm-diagram cm-diagram-below' : 'cm-diagram';
    const { source } = this;
    const onExport = view.state.facet(diagramExport);
    mounted.set(
      host,
      mountDiagram(host, source, this.theme, {
        delayMs: DIAGRAM_EDIT_DELAY_MS,
        ...(onExport === null ? {} : { onExport }),
        onShown: () => {
          remember(source, host.offsetHeight);
          // Its height is known once it shows.
          view.requestMeasure();
        },
      }),
    );
    return host;
  }

  override updateDOM(dom: HTMLElement, _view: EditorView, from: DiagramWidget): boolean {
    const shown = mounted.get(dom);
    if (shown === undefined || from.below !== this.below) {
      return false;
    }
    // The same diagram, edited or in the other theme: the one shown stays until the new one is drawn.
    shown.update(this.source, this.theme);
    return true;
  }

  override get estimatedHeight(): number {
    return heights.get(this.source) ?? -1;
  }

  override destroy(dom: HTMLElement): void {
    mounted.get(dom)?.destroy();
    mounted.delete(dom);
  }

  override ignoreEvent(event: Event): boolean {
    // A click on the diagram puts the cursor in its block, to edit it; one on its export only exports it.
    return event.target instanceof Element && event.target.closest('.note-diagram-export') !== null;
  }
}

/** Whether the selection touches the lines from `from` to `to`. */
function touches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

/** A fenced block's text: its lines between the fences, less the fence's own indentation (as CommonMark reads it). */
function blockText(state: EditorState, firstLine: number, lastLine: number, indent: number): string {
  const lines: string[] = [];
  for (let number = firstLine; number <= lastLine; number++) {
    const { text } = state.doc.line(number);
    const leading = /^ */u.exec(text)?.[0].length ?? 0;
    lines.push(text.slice(Math.min(leading, indent)));
  }
  return lines.join('\n');
}

/** The diagram of one ```mermaid block, in its place or below it, or nothing. */
function diagramOf(state: EditorState, block: SyntaxNode, theme: Theme): Range<Decoration> | null {
  const info = block.getChild('CodeInfo');
  if (info === null || !isMermaidInfo(state.sliceDoc(info.from, info.to))) {
    return null;
  }
  const open = state.doc.lineAt(block.from);
  const marks = block.getChildren('CodeMark');
  const close = marks.length > 1 ? marks[marks.length - 1] : undefined;
  const closeLine = close === undefined ? null : state.doc.lineAt(close.from);
  const lastLine = closeLine ?? state.doc.lineAt(block.to);
  const indent = /^ */u.exec(open.text)?.[0].length ?? 0;
  const source = blockText(state, open.number + 1, closeLine === null ? lastLine.number : closeLine.number - 1, indent);
  if (source.trim() === '') {
    return null;
  }
  if (touches(state, open.from, lastLine.to)) {
    return Decoration.widget({ widget: new DiagramWidget(source, theme, true), block: true, side: 1 }).range(
      lastLine.to,
    );
  }
  // A block not closed reaches the end of the note: its text stays until it is.
  return closeLine === null
    ? null
    : Decoration.replace({ widget: new DiagramWidget(source, theme, false), block: true }).range(
        open.from,
        closeLine.to,
      );
}

/** Nodes that may hold a fenced block: a list's items. A quote's blocks keep their text, as said above. */
const CONTAINERS = new Set(['Document', 'BulletList', 'OrderedList', 'ListItem']);

/**
 * The diagrams of the parsed note. CodeMirror parses an edit for 20 ms and leaves the rest to later, so on a busy
 * device the tree may stop short of the note's end: from the first block it does not hold whole, the diagrams `shown`
 * (mapped through the edit) stay as they are until the parse ends, rather than going and coming back.
 */
function decorations(state: EditorState, shown: DecorationSet = Decoration.none): DecorationSet {
  const theme = state.facet(diagramTheme);
  const ranges: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const parsedTo = syntaxTreeAvailable(state) ? Infinity : tree.length;
  let keptFrom = parsedTo;
  tree.iterate({
    enter: (node) => {
      if (node.name === 'FencedCode') {
        if (node.to >= parsedTo) {
          keptFrom = Math.min(keptFrom, node.from);
          return false;
        }
        const diagram = diagramOf(state, node.node, theme);
        if (diagram !== null) {
          ranges.push(diagram);
        }
        return false;
      }
      return CONTAINERS.has(node.name);
    },
  });
  if (keptFrom !== Infinity) {
    shown.between(keptFrom, state.doc.length, (from, to, diagram) => {
      if (from >= keptFrom) {
        ranges.push(diagram.range(from, to));
      }
    });
  }
  return Decoration.set(ranges, true);
}

/** Live preview's diagrams, made again when the text, the selection, the parse or the theme changes. */
export const diagramPreview = StateField.define<DecorationSet>({
  create: decorations,
  update(value, transaction) {
    const { startState, state } = transaction;
    return transaction.docChanged ||
      transaction.selection !== undefined ||
      syntaxTree(startState) !== syntaxTree(state) ||
      startState.facet(diagramTheme) !== state.facet(diagramTheme)
      ? decorations(state, value.map(transaction.changes))
      : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
