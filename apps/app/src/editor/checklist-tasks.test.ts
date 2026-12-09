import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ChecklistLine } from '@mosaic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { checklistTaskButtons, checklistTasks, makeTaskKeymap } from './checklist-tasks';

// UC-37 step 1 in the editor: in live preview each unticked checklist line with text offers Make a task beside it, and
// Ctrl+Shift+Enter (Cmd on a Mac) makes one of the line at the cursor, in either mode; ticked lines, other lines and
// lines in code offer nothing.

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

const NOTE = [
  '# Plans',
  '- [ ] Buy paint',
  '- [x] Sand the walls',
  '  2. [ ] Call the plumber',
  '```',
  '- [ ] in code',
  '```',
].join('\n');

function editor(doc: string, make: ((line: ChecklistLine) => void) | null, cursor = 0, buttons = true): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [
        markdown({ base: markdownLanguage }),
        checklistTasks.of(make === null ? null : { make }),
        makeTaskKeymap,
        ...(buttons ? [checklistTaskButtons] : []),
      ],
    }),
  });
  views.push(view);
  return view;
}

function buttonsOf(view: EditorView): HTMLButtonElement[] {
  return [...view.contentDOM.querySelectorAll<HTMLButtonElement>('button.cm-make-task')];
}

describe('checklistTaskButtons (UC-37 step 1)', () => {
  it('given unticked checklist lines, when shown, then each offers Make a task, named after its text', () => {
    // Act
    const view = editor(NOTE, vi.fn());

    // Assert
    expect(buttonsOf(view).map((button) => [button.textContent, button.getAttribute('aria-label')])).toEqual([
      ['Make a task', 'Make a task of “Buy paint”'],
      ['Make a task', 'Make a task of “Call the plumber”'],
    ]);
    expect(buttonsOf(view)[0]?.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+Enter');
  });

  it('given Make a task pressed, when the line moved since it was drawn, then the line as it is now is made a task', () => {
    // Arrange
    const make = vi.fn();
    const view = editor(NOTE, make);
    view.dispatch({ changes: { from: 0, insert: 'New first line\n' } });

    // Act
    buttonsOf(view)[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // Assert
    expect(make).toHaveBeenCalledWith(
      expect.objectContaining({ line: 4, text: 'Call the plumber', raw: '  2. [ ] Call the plumber' }),
    );
  });

  it('given the line ticked meanwhile, when Make a task is pressed on a button left over, then nothing is made', () => {
    // Arrange
    const make = vi.fn();
    const view = editor('- [ ] Buy paint', make);
    const [button] = buttonsOf(view);
    // The button as drawn, its line ticked since: a click on it makes nothing.
    vi.spyOn(view, 'posAtDOM').mockReturnValue(0);
    view.dispatch({ changes: { from: 3, to: 4, insert: 'x' } });

    // Act
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // Assert
    expect(make).not.toHaveBeenCalled();
    expect(buttonsOf(view)).toEqual([]);
  });

  it('given no way to make tasks, when shown, then no line offers one', () => {
    // Act
    const view = editor(NOTE, null);

    // Assert
    expect(buttonsOf(view)).toEqual([]);
  });
});

describe('makeTaskKeymap (UC-37 step 1)', () => {
  function press(view: EditorView) {
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
    );
  }

  it('given the cursor on an unticked checklist line, when Ctrl+Shift+Enter is pressed, then its line is made a task', () => {
    // Arrange
    const make = vi.fn();
    const view = editor(NOTE, make, NOTE.indexOf('Buy'), false);

    // Act
    press(view);

    // Assert
    expect(make).toHaveBeenCalledWith(expect.objectContaining({ line: 1, text: 'Buy paint' }));
  });

  it('given the cursor on a ticked line or in code, when Ctrl+Shift+Enter is pressed, then nothing is made', () => {
    // Arrange
    const make = vi.fn();
    const ticked = editor(NOTE, make, NOTE.indexOf('Sand'), false);
    const code = editor(NOTE, make, NOTE.indexOf('in code'), false);

    // Act
    press(ticked);
    press(code);

    // Assert
    expect(make).not.toHaveBeenCalled();
  });
});
