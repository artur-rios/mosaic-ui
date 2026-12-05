import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { NoteEditor, type NoteEditorProps } from './NoteEditor';

function show(overrides: Partial<NoteEditorProps> = {}) {
  const props: NoteEditorProps = {
    label: 'Text of Idea',
    text: '# Idea\n\nSome **bold** text.\n',
    external: 0,
    mode: 'live-preview',
    toolbar: true,
    onChange: vi.fn(),
    onBlur: vi.fn(),
    onToggleReading: vi.fn(),
    ...overrides,
  };
  const result = render(<NoteEditor {...props} />);
  const content = screen.getByRole('textbox', { name: 'Text of Idea' });
  const view = EditorView.findFromDOM(content);
  if (view === null) {
    throw new Error('no editor');
  }
  return {
    props,
    view,
    content,
    rerender: (next: Partial<NoteEditorProps>) => {
      result.rerender(<NoteEditor {...props} {...next} />);
    },
  };
}

function lines(content: HTMLElement): string[] {
  return [...content.querySelectorAll('.cm-line')].map((line) => line.textContent);
}

describe('NoteEditor (UC-19)', () => {
  it('given a note, when shown, then it is a labelled text box holding the note in live preview (FR-NO-04)', () => {
    // Act
    const { content, view } = show();

    // Assert
    expect(view.state.doc.toString()).toBe('# Idea\n\nSome **bold** text.\n');
    expect(content.getAttribute('aria-multiline')).toBe('true');
    expect(lines(content).slice(1, 3)).toEqual(['', 'Some bold text.']);
  });

  it('given edit mode, when shown, then the Markdown shows as typed on every line (FR-NO-05)', () => {
    // Act
    const { content } = show({ mode: 'edit' });

    // Assert
    expect(lines(content)).toEqual(['# Idea', '', 'Some **bold** text.', '']);
  });

  it('given the mode switched, when shown again, then the editor follows it', () => {
    // Arrange
    const { content, rerender } = show({ mode: 'edit' });

    // Act
    rerender({ mode: 'live-preview' });

    // Assert
    expect(lines(content)[2]).toBe('Some bold text.');
  });

  it('given typing, when the text changes, then the whole text is reported', () => {
    // Arrange
    const { view, props } = show();

    // Act
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'more' }, userEvent: 'input.type' });

    // Assert
    expect(props.onChange).toHaveBeenCalledWith('# Idea\n\nSome **bold** text.\nmore');
  });

  it('given a change from elsewhere, when it arrives, then the editor takes it in, keeps its cursor and does not report it as typing (AF-01)', () => {
    // Arrange
    const { view, props, rerender } = show({ text: 'one\ntwo\nthree\n' });
    view.dispatch({ selection: EditorSelection.cursor('one\ntwo\nth'.length) });

    // Act
    rerender({ text: 'ONE, first\ntwo\nthree\nfour\n', external: 1 });

    // Assert
    expect(view.state.doc.toString()).toBe('ONE, first\ntwo\nthree\nfour\n');
    expect(view.state.selection.main.head).toBe('ONE, first\ntwo\nth'.length);
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it('given the toolbar on, when Bold is pressed with a word selected, then the word is bold Markdown (FR-NO-06)', async () => {
    // Arrange
    const user = userEvent.setup();
    const { view, props } = show({ text: 'a word here' });
    view.dispatch({ selection: EditorSelection.range(2, 6) });

    // Act
    await user.click(screen.getByRole('button', { name: 'Bold' }));

    // Assert
    expect(view.state.doc.toString()).toBe('a **word** here');
    expect(props.onChange).toHaveBeenCalledWith('a **word** here');
  });

  it('given the toolbar off, when shown, then there is none', () => {
    // Act
    show({ toolbar: false });

    // Assert
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('given the toolbar, when moved through with the keyboard, then it is one tab stop and the arrows, Home and End move along it', async () => {
    // Arrange
    const user = userEvent.setup();
    show();
    const toolbar = screen.getByRole('toolbar', { name: 'Formatting' });
    const buttons = [...toolbar.querySelectorAll('button')];

    // Act
    buttons[0]?.focus();
    await user.keyboard('{ArrowRight}');
    const second = document.activeElement;
    await user.keyboard('{End}');
    const last = document.activeElement;
    await user.keyboard('{ArrowRight}');
    const wrapped = document.activeElement;
    await user.keyboard('{ArrowLeft}{Home}');

    // Assert
    expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    expect(second).toBe(screen.getByRole('button', { name: 'Italic' }));
    expect(last).toBe(screen.getByRole('button', { name: 'Code block' }));
    expect(wrapped).toBe(screen.getByRole('button', { name: 'Bold' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Bold' }));
    expect(screen.getByRole('button', { name: 'Bold' }).getAttribute('aria-keyshortcuts')).toBe('Control+B');
  });

  it('given the keyboard in the editor, when Ctrl+B and Ctrl+E are pressed, then the selection is bold and read mode is asked for', async () => {
    // Arrange
    const user = userEvent.setup();
    const { view, content, props } = show({ text: 'a word' });
    view.focus();
    view.dispatch({ selection: EditorSelection.range(2, 6) });

    // Act
    await user.type(content, '{Control>}b{/Control}', { skipClick: true });
    await user.type(content, '{Control>}e{/Control}', { skipClick: true });

    // Assert
    expect(view.state.doc.toString()).toBe('a **word**');
    expect(props.onToggleReading).toHaveBeenCalledTimes(1);
  });

  it('given the editor focused, when it loses focus, then it says so, so the note is saved', () => {
    // Arrange
    const { view, props } = show();
    view.focus();

    // Act
    view.contentDOM.blur();

    // Assert
    expect(props.onBlur).toHaveBeenCalled();
  });
});
