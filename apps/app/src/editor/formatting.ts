import { EditorSelection, type ChangeSpec, type EditorState, type StateCommand } from '@codemirror/state';

// The formatting toolbar's actions (FR-NO-06), as CodeMirror commands: each writes plain Markdown at the selection, so
// the note stays a Markdown file whatever wrote it, and each is also a shortcut where editors commonly have one.

/** Wraps each selection in `marker`, or unwraps it when it already is; an empty one gets both, the cursor between. */
function toggleWrap(marker: string): StateCommand {
  const size = marker.length;
  return ({ state, dispatch }) => {
    const wrapped = (from: number, to: number) => {
      if (state.sliceDoc(from - size, from) !== marker || state.sliceDoc(to, to + size) !== marker) {
        return false;
      }
      // `*` beside `**` is bold, not italic: italic goes inside it.
      return !(
        size === 1 &&
        state.sliceDoc(from - 2, from - 1) === marker &&
        state.sliceDoc(to + 1, to + 2) === marker
      );
    };
    dispatch(
      state.update(
        state.changeByRange((range) => {
          if (wrapped(range.from, range.to)) {
            return {
              changes: [
                { from: range.from - size, to: range.from },
                { from: range.to, to: range.to + size },
              ],
              range: EditorSelection.range(range.from - size, range.to - size),
            };
          }
          return {
            changes: [
              { from: range.from, insert: marker },
              { from: range.to, insert: marker },
            ],
            range: EditorSelection.range(range.from + size, range.to + size),
          };
        }),
        { scrollIntoView: true, userEvent: 'input.format' },
      ),
    );
    return true;
  };
}

/** The lines the selections touch, each once, in order. */
function selectedLines(state: EditorState) {
  const lines = new Map<number, ReturnType<EditorState['doc']['line']>>();
  for (const range of state.selection.ranges) {
    for (let number = state.doc.lineAt(range.from).number; number <= state.doc.lineAt(range.to).number; number++) {
      lines.set(number, state.doc.line(number));
    }
  }
  return [...lines.values()].sort((a, b) => a.number - b.number);
}

/**
 * Gives every selected line the mark `prefix` (the n-th line's, counted from 0), replacing what `replaces` matches, or,
 * when every one has a mark `marked` matches, takes them away.
 */
function toggleLinePrefix(marked: RegExp, prefix: (index: number) => string, replaces: RegExp = marked): StateCommand {
  return ({ state, dispatch }) => {
    const lines = selectedLines(state);
    const all = lines.every((line) => marked.test(line.text));
    const changes: ChangeSpec[] = lines.map((line, index) => {
      if (all) {
        return { from: line.from, to: line.from + (marked.exec(line.text)?.[0].length ?? 0) };
      }
      return { from: line.from, to: line.from + (replaces.exec(line.text)?.[0].length ?? 0), insert: prefix(index) };
    });
    dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  };
}

export const toggleBold = toggleWrap('**');
export const toggleItalic = toggleWrap('*');
export const toggleStrikethrough = toggleWrap('~~');
export const toggleInlineCode = toggleWrap('`');
export const toggleHeading = toggleLinePrefix(/^# /u, () => '# ', /^#{1,6} /u);
export const toggleBulletList = toggleLinePrefix(/^[-*+] /u, () => '- ');
export const toggleNumberedList = toggleLinePrefix(/^\d+[.)] /u, (index) => `${String(index + 1)}. `);
export const toggleTaskList = toggleLinePrefix(/^[-*+] \[[ xX]\] /u, () => '- [ ] ', /^[-*+] (?:\[[ xX]\] )?/u);
export const toggleQuote = toggleLinePrefix(/^> /u, () => '> ');

/** `[selection](…)`, the cursor where the address goes; without a selection, the cursor where the link's text goes. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  dispatch(
    state.update(
      state.changeByRange((range) =>
        range.empty
          ? { changes: { from: range.from, insert: '[]()' }, range: EditorSelection.cursor(range.from + 1) }
          : {
              changes: [
                { from: range.from, insert: '[' },
                { from: range.to, insert: ']()' },
              ],
              range: EditorSelection.cursor(range.to + 3),
            },
      ),
      { scrollIntoView: true, userEvent: 'input.format' },
    ),
  );
  return true;
};

/** Fences the selected lines as a code block. */
export const fenceCodeBlock: StateCommand = ({ state, dispatch }) => {
  const lines = selectedLines(state);
  const first = lines[0];
  const last = lines.at(-1);
  if (first === undefined || last === undefined) {
    return false;
  }
  dispatch(
    state.update({
      changes: [
        { from: first.from, insert: '```\n' },
        { from: last.to, insert: '\n```' },
      ],
      scrollIntoView: true,
      userEvent: 'input.format',
    }),
  );
  return true;
};

export interface FormattingAction {
  id: string;
  label: string;
  /** CodeMirror's key name for its shortcut, `Mod` being Ctrl, or Cmd on a Mac. */
  shortcut?: string;
  run: StateCommand;
}

/** The toolbar's actions, in its order. */
export const FORMATTING_ACTIONS: readonly FormattingAction[] = [
  { id: 'bold', label: 'Bold', shortcut: 'Mod-b', run: toggleBold },
  { id: 'italic', label: 'Italic', shortcut: 'Mod-i', run: toggleItalic },
  { id: 'strikethrough', label: 'Strikethrough', run: toggleStrikethrough },
  { id: 'code', label: 'Inline code', run: toggleInlineCode },
  { id: 'heading', label: 'Heading', run: toggleHeading },
  { id: 'bullets', label: 'Bulleted list', run: toggleBulletList },
  { id: 'numbers', label: 'Numbered list', run: toggleNumberedList },
  { id: 'tasks', label: 'Task list', run: toggleTaskList },
  { id: 'quote', label: 'Quote', run: toggleQuote },
  { id: 'link', label: 'Link', shortcut: 'Mod-k', run: insertLink },
  { id: 'code-block', label: 'Code block', run: fenceCodeBlock },
];
