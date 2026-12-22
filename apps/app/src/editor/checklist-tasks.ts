import { Facet, type EditorState, type Range } from '@codemirror/state';
import {
  Decoration,
  keymap,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import { checklistLineAt, checklistLines, type ChecklistLine } from '@mosaic/core';

// Turning a checklist line into a task in the editor (UC-37 step 1): in live preview, each unticked checklist line with
// text, as the core reads them (outside code, comments and front matter), offers Make a task beside it; and
// Ctrl+Shift+Enter (Cmd on a Mac) makes one of the line at the cursor, in live preview and in edit mode. Which line is
// read when the action is taken, so a line that moved since it was drawn is still the one, and one ticked since offers
// nothing. The file is never changed here: the task form opens, and the line is rewritten once the task is made.

/** What the editor does with a line to make a task of; none offers nothing. */
export interface ChecklistTasksConfig {
  make: (line: ChecklistLine) => void;
}

/** The editor's way to make a task of a checklist line; none when null. */
export const checklistTasks = Facet.define<ChecklistTasksConfig | null, ChecklistTasksConfig | null>({
  combine: (values) => values[values.length - 1] ?? null,
});

/** The key that makes a task of the line at the cursor, as CodeMirror names it and as `aria-keyshortcuts` does. */
const MAKE_TASK_KEY = 'Mod-Shift-Enter';
const MAKE_TASK_SHORTCUT = 'Control+Shift+Enter';

/** The unticked checklist lines of the editor's text, read once per version of it. */
const read = new WeakMap<EditorState['doc'], ChecklistLine[]>();

function linesOf(state: EditorState): ChecklistLine[] {
  let lines = read.get(state.doc);
  if (lines === undefined) {
    lines = checklistLines(state.doc.toString());
    read.set(state.doc, lines);
  }
  return lines;
}

/** Makes a task of the line holding `pos`, when it is an unticked checklist line; answers whether it did. */
function makeTaskAt(view: EditorView, pos: number): boolean {
  const config = view.state.facet(checklistTasks);
  const line =
    config === null ? null : checklistLineAt(view.state.doc.toString(), view.state.doc.lineAt(pos).number - 1);
  if (config === null || line === null) {
    return false;
  }
  config.make(line);
  return true;
}

/** Make a task, beside a checklist line, named after its text. */
class MakeTaskWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  override eq(other: MakeTaskWidget): boolean {
    return other.text === this.text;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-make-task';
    button.textContent = 'Make a task';
    button.title = 'Make a task of this line (Ctrl+Shift+Enter)';
    button.setAttribute('aria-label', `Make a task of “${this.text}”`);
    button.setAttribute('aria-keyshortcuts', MAKE_TASK_SHORTCUT);
    // The cursor stays where it was: the press is on the button, not into the text.
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      makeTaskAt(view, view.posAtDOM(button));
    });
    return button;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function buttons(view: EditorView): DecorationSet {
  if (view.state.facet(checklistTasks) === null) {
    return Decoration.none;
  }
  const { doc } = view.state;
  const ranges: Range<Decoration>[] = [];
  for (const line of linesOf(view.state)) {
    const at = doc.line(line.line + 1);
    if (view.visibleRanges.some(({ from, to }) => at.to >= from && at.from <= to)) {
      ranges.push(Decoration.widget({ widget: new MakeTaskWidget(line.text), side: 1 }).range(at.to));
    }
  }
  return Decoration.set(ranges, true);
}

/** Live preview's Make a task beside each unticked checklist line, made again when the text or the viewport changes. */
export const checklistTaskButtons = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buttons(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.startState.facet(checklistTasks) !== update.state.facet(checklistTasks)
      ) {
        this.decorations = buttons(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Ctrl+Shift+Enter (Cmd on a Mac) makes a task of the checklist line at the cursor, in either mode. */
export const makeTaskKeymap = keymap.of([
  {
    key: MAKE_TASK_KEY,
    run: (view) => makeTaskAt(view, view.state.selection.main.head),
  },
]);
