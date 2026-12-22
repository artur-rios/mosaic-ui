import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import {
  FORMATTING_ACTIONS,
  insertLink,
  toggleBold,
  toggleBulletList,
  fenceCodeBlock,
  toggleHeading,
  toggleInlineCode,
  toggleItalic,
  toggleNumberedList,
  toggleQuote,
  toggleStrikethrough,
  toggleTaskList,
} from './formatting';

/** The text with `[` and `]` marking the selection, or `|` the cursor. */
function stateOf(marked: string): EditorState {
  const cursor = marked.indexOf('|');
  if (cursor !== -1) {
    return EditorState.create({
      doc: marked.replace('|', ''),
      selection: EditorSelection.cursor(cursor),
    });
  }
  const from = marked.indexOf('[');
  const to = marked.indexOf(']') - 1;
  return EditorState.create({
    doc: marked.replace('[', '').replace(']', ''),
    selection: EditorSelection.range(from, to),
  });
}

function marked(state: EditorState): string {
  const { from, to } = state.selection.main;
  const doc = state.doc.toString();
  return from === to
    ? `${doc.slice(0, from)}|${doc.slice(from)}`
    : `${doc.slice(0, from)}[${doc.slice(from, to)}]${doc.slice(to)}`;
}

function run(command: StateCommand, text: string): string {
  let state = stateOf(text);
  command({
    state,
    dispatch: (transaction) => {
      state = transaction.state;
    },
  });
  return marked(state);
}

describe('formatting commands (FR-NO-06)', () => {
  it.each([
    [toggleBold, 'a [word] b', 'a **[word]** b'],
    [toggleItalic, 'a [word] b', 'a *[word]* b'],
    [toggleStrikethrough, 'a [word] b', 'a ~~[word]~~ b'],
    [toggleInlineCode, 'a [word] b', 'a `[word]` b'],
    [toggleBold, 'a **[word]** b', 'a [word] b'],
    [toggleBold, 'a |b', 'a **|**b'],
  ])('given %o on %s, when run, then the text is %s', (command, before, after) => {
    // Act
    const result = run(command, before);

    // Assert
    expect(result).toBe(after);
  });

  it.each([
    [toggleHeading, 'Ti|tle', '# Ti|tle'],
    [toggleHeading, '# Ti|tle', 'Ti|tle'],
    [toggleHeading, '### Ti|tle', '# Ti|tle'],
    [toggleBulletList, '[one\ntwo]', '- [one\n- two]'],
    [toggleBulletList, '[- one\n- two]', '[one\ntwo]'],
    [toggleNumberedList, '[one\ntwo]', '1. [one\n2. two]'],
    [toggleNumberedList, '[1. one\n2. two]', '[one\ntwo]'],
    [toggleTaskList, 'buy |milk', '- [ ] buy |milk'],
    [toggleTaskList, '- [ ] buy |milk', 'buy |milk'],
    [toggleQuote, 'said |this', '> said |this'],
  ])(
    'given a line command on %s, when run, then each selected line gets or loses its mark',
    (command, before, after) => {
      // Act
      const result = run(command, before);

      // Assert
      expect(result).toBe(after);
    },
  );

  it('given a selection, when a link is inserted, then the text is the link text and the cursor waits for the address', () => {
    // Act
    const result = run(insertLink, 'see [the site] now');

    // Assert
    expect(result).toBe('see [the site](|) now');
  });

  it('given no selection, when a link is inserted, then the cursor waits for the link text', () => {
    // Act
    const result = run(insertLink, 'see |');

    // Assert
    expect(result).toBe('see [|]()');
  });

  it('given selected lines, when made a code block, then fences surround them', () => {
    // Act
    const result = run(fenceCodeBlock, 'before\n[let a = 1;]\nafter');

    // Assert
    expect(result).toBe('before\n```\n[let a = 1;]\n```\nafter');
  });

  it('given the toolbar actions, when listed, then each has a label and the common ones a shortcut', () => {
    // Assert
    expect(FORMATTING_ACTIONS.map((action) => action.label)).toEqual([
      'Bold',
      'Italic',
      'Strikethrough',
      'Inline code',
      'Heading',
      'Bulleted list',
      'Numbered list',
      'Task list',
      'Quote',
      'Link',
      'Code block',
    ]);
    expect(FORMATTING_ACTIONS.find((action) => action.label === 'Bold')?.shortcut).toBe('Mod-b');
    expect(FORMATTING_ACTIONS.find((action) => action.label === 'Italic')?.shortcut).toBe('Mod-i');
  });
});
