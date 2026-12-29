import { acceptCompletion, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { forceParsing } from '@codemirror/language';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LinkTargets } from '@mosaic/core';

import { NoteEditor, type NoteEditorLinks, type NoteEditorProps } from './NoteEditor';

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
  // The parser works in time slices: on a busy host the first render may come before it reached the end, and the
  // live preview then shows Markdown as typed until it does. Parse it all now, so what a test reads is settled.
  forceParsing(view, view.state.doc.length, 5000);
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

describe('NoteEditor links (UC-21)', () => {
  function links(overrides: Partial<NoteEditorLinks> = {}): NoteEditorLinks {
    return {
      source: 'Daily.md',
      targets: new LinkTargets(['Idea.md', 'Daily.md']),
      headings: vi.fn(() => Promise.resolve([{ level: 1, text: 'Plan', line: 1 }])),
      follow: vi.fn(),
      ...overrides,
    };
  }

  it('given [[ typed, when suggestions open, then the vault’s notes are offered and the picked one is linked (step 1)', async () => {
    // Arrange
    const { view } = show({ text: '', links: links() });
    view.dispatch({ changes: { from: 0, insert: 'See [[Ide' }, selection: { anchor: 9 } });

    // Act
    startCompletion(view);
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).map((option) => option.label)).toEqual(['Idea']);
    });
    // The editor takes a pick a moment after the suggestions open, as for a person.
    await vi.waitFor(() => {
      expect(acceptCompletion(view)).toBe(true);
    });

    // Assert
    expect(view.state.doc.toString()).toBe('See [[Idea]]');
  });

  it('given a link and the keyboard, when Alt+Enter is pressed on it, then it is followed (step 3)', () => {
    // Arrange
    const options = links();
    const { view } = show({ text: '[[Idea#Plan]]', links: options });
    view.dispatch({ selection: EditorSelection.cursor(4) });

    // Act
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));

    // Assert
    expect(options.follow).toHaveBeenCalledWith({ path: 'Idea', subpath: '#Plan' });
  });

  it('given a link to a note that does not exist, when shown, then it is marked missing (AF-01)', () => {
    // Act
    const { content } = show({ text: '[[Later]]', mode: 'edit', links: links() });

    // Assert
    expect(content.querySelector('.cm-wikilink-missing')?.textContent).toBe('Later');
  });

  it('given a line to jump to, when shown and when asked again, then the cursor is at the start of that line (AF-02)', () => {
    // Arrange
    const { view, rerender } = show({ text: 'one\ntwo\nthree\n', jump: { line: 2, seq: 1 } });
    const first = view.state.selection.main.head;

    // Act
    rerender({ jump: { line: 3, seq: 2 } });

    // Assert
    expect(first).toBe(4);
    expect(view.state.selection.main.head).toBe(8);
  });

  it('given a line past the end, when jumped to, then the cursor goes to the last line', () => {
    // Act
    const { view } = show({ text: 'one\ntwo', jump: { line: 9, seq: 1 } });

    // Assert
    expect(view.state.selection.main.head).toBe(4);
  });
});

describe('NoteEditor attachments (UC-23)', () => {
  const photo = () => new File([new Uint8Array([1, 2])], 'photo.png', { type: 'image/png' });

  /** A clipboard or a drag holding `files` and, when given, text. */
  function transfer(files: File[], text = '') {
    return {
      files: Object.assign([...files], { item: (index: number) => files[index] ?? null }),
      types: [...(files.length > 0 ? ['Files'] : []), ...(text === '' ? [] : ['text/plain'])],
      getData: (type: string) => (type === 'text/plain' ? text : ''),
    };
  }

  function event(
    type: 'paste' | 'drop',
    data: ReturnType<typeof transfer>,
    at: { x: number; y: number } = { x: 0, y: 0 },
  ) {
    const raised = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(raised, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data });
    Object.assign(raised, { clientX: at.x, clientY: at.y });
    return raised;
  }

  it('given a file picked, when added, then its embed is inserted at the cursor and the change is reported (steps 1 to 3)', async () => {
    // Arrange
    const attach = vi.fn(() => Promise.resolve(['![[photo.png]]']));
    const { view, props } = show({ text: 'Look: \nend', attach });
    view.dispatch({ selection: EditorSelection.cursor(6) });
    const file = photo();

    // Act
    await userEvent.upload(screen.getByLabelText('Attach a file'), file);

    // Assert
    await vi.waitFor(() => {
      expect(view.state.doc.toString()).toBe('Look: ![[photo.png]]\nend');
    });
    expect(attach).toHaveBeenCalledWith([file], 'pick');
    expect(props.onChange).toHaveBeenLastCalledWith('Look: ![[photo.png]]\nend');
    expect(view.state.selection.main.head).toBe(20);
  });

  it('given several files picked, when added, then their embeds go in one per line', async () => {
    // Arrange
    const attach = vi.fn(() => Promise.resolve(['![[a.png]]', '![[b.pdf]]']));
    const { view } = show({ text: '', attach });

    // Act
    await userEvent.upload(screen.getByLabelText('Attach a file'), [photo(), photo()]);

    // Assert
    await vi.waitFor(() => {
      expect(view.state.doc.toString()).toBe('![[a.png]]\n![[b.pdf]]');
    });
  });

  it('given an image pasted with no text, when added, then it is attached as pasted and its embed goes at the cursor', async () => {
    // Arrange
    const attach = vi.fn(() => Promise.resolve(['![[Pasted image 20261205100000.png]]']));
    const { view } = show({ text: 'ab', attach });
    view.dispatch({ selection: EditorSelection.cursor(1) });
    const file = photo();

    // Act
    view.contentDOM.dispatchEvent(event('paste', transfer([file])));

    // Assert
    await vi.waitFor(() => {
      expect(view.state.doc.toString()).toBe('a![[Pasted image 20261205100000.png]]b');
    });
    expect(attach).toHaveBeenCalledWith([file], 'paste');
  });

  it('given text pasted, with or without a file, when pasted, then it is text: nothing is attached', () => {
    // Arrange
    const attach = vi.fn(() => Promise.resolve(['![[photo.png]]']));
    const { view } = show({ text: '', attach });

    // Act
    view.contentDOM.dispatchEvent(event('paste', transfer([photo()], 'some cells')));

    // Assert
    expect(attach).not.toHaveBeenCalled();
  });

  it('given a file dropped on the text, when added, then the cursor goes where it fell and its embed is inserted there', async () => {
    // Arrange
    const attach = vi.fn(() => Promise.resolve(['![[photo.png]]']));
    const { view } = show({ text: 'one\ntwo', attach });
    vi.spyOn(view, 'posAtCoords').mockReturnValue(4);

    // Act
    view.contentDOM.dispatchEvent(event('drop', transfer([photo()]), { x: 10, y: 20 }));

    // Assert
    await vi.waitFor(() => {
      expect(view.state.doc.toString()).toBe('one\n![[photo.png]]two');
    });
    expect(attach).toHaveBeenCalledWith([expect.any(File)], 'drop');
  });

  it('given a file refused, when added, then nothing is inserted', async () => {
    // Arrange
    const attach = vi.fn(() => Promise.resolve([]));
    const { view } = show({ text: 'same', attach });

    // Act
    await userEvent.upload(screen.getByLabelText('Attach a file'), photo());

    // Assert
    await vi.waitFor(() => {
      expect(attach).toHaveBeenCalled();
    });
    expect(view.state.doc.toString()).toBe('same');
  });

  it('given no way to attach, when shown, then there is no control for it and a dropped file is left to the editor', () => {
    // Act
    const { view } = show();
    const dropped = event('drop', transfer([photo()]));
    view.contentDOM.dispatchEvent(dropped);

    // Assert
    expect(screen.queryByLabelText('Attach a file')).toBeNull();
  });
});

describe('NoteEditor diagrams (UC-25)', () => {
  const NOTE = '# Plan\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n\nAfter.';

  it('given a Mermaid block in live preview, when shown with the cursor elsewhere, then its diagram shows in its place', async () => {
    // Act
    const { content } = show({ text: NOTE });

    // Assert
    const diagram = await screen.findByRole('img', { name: 'Mermaid diagram' });
    expect(content.contains(diagram)).toBe(true);
    expect(lines(content)).not.toContain('flowchart LR');
  });

  it('given edit mode, when shown, then the block stays text', () => {
    // Act
    const { content } = show({ text: NOTE, mode: 'edit' });

    // Assert
    expect(lines(content)).toContain('flowchart LR');
    expect(content.querySelector('.cm-diagram')).toBeNull();
  });

  it('given the theme switched, when shown again, then the diagram is drawn in the new theme (AF-02)', async () => {
    // Arrange
    const { rerender } = show({ text: NOTE, theme: 'light' });
    await screen.findByRole('img', { name: 'Mermaid diagram' });

    // Act
    rerender({ theme: 'dark' });

    // Assert
    await vi.waitFor(() => {
      const image = screen.getByRole<HTMLImageElement>('img', { name: 'Mermaid diagram' });
      expect(decodeURIComponent(image.src)).toContain('--pele-fg:#ffffff;');
    });
  });
});

describe('NoteEditor exporting diagrams (UC-27 step 1)', () => {
  const NOTE = '# Plan\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n\nAfter.';

  it('given a way to export, when a diagram shows in live preview, then its action exports its text, the latest way given', async () => {
    // Arrange
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = show({ text: NOTE, onExportDiagram: first });
    rerender({ onExportDiagram: latest });

    // Act
    (await screen.findByRole('button', { name: 'Export the diagram' })).click();

    // Assert
    expect(latest).toHaveBeenCalledWith('flowchart LR\n  A[Start] --> B[Done]');
    expect(first).not.toHaveBeenCalled();
  });

  it('given no way to export, when a diagram shows, then no export is offered', async () => {
    // Act
    show({ text: NOTE });

    // Assert
    await screen.findByRole('img', { name: 'Mermaid diagram' });
    expect(screen.queryByRole('button', { name: 'Export the diagram' })).toBeNull();
  });
});

describe('NoteEditor checklist lines and tasks (UC-37)', () => {
  const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

  it('given a way to make tasks, when Make a task is pressed beside a checklist line in live preview, then its line is given', async () => {
    // Arrange
    const onMakeTask = vi.fn();
    const { content } = show({ text: '# Plans\n- [ ] Buy paint\n', onMakeTask });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Make a task of “Buy paint”' }));

    // Assert
    expect(onMakeTask).toHaveBeenCalledWith(expect.objectContaining({ line: 1, text: 'Buy paint' }));
    expect(content.querySelectorAll('.cm-make-task')).toHaveLength(1);
  });

  it('given edit mode, when shown, then no line offers a task, and Ctrl+Shift+Enter still makes one of the line at the cursor', () => {
    // Arrange
    const onMakeTask = vi.fn();
    const { view } = show({ text: '- [ ] Buy paint', mode: 'edit', onMakeTask });
    view.dispatch({ selection: EditorSelection.cursor(8) });

    // Act
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, shiftKey: true, bubbles: true }),
    );

    // Assert
    expect(screen.queryByRole('button', { name: /Make a task/u })).toBeNull();
    expect(onMakeTask).toHaveBeenCalledWith(expect.objectContaining({ line: 0, text: 'Buy paint' }));
  });

  it('given no way to make tasks, when shown, then no line offers one', () => {
    // Act
    show({ text: '- [ ] Buy paint\n' });

    // Assert
    expect(screen.queryByRole('button', { name: /Make a task/u })).toBeNull();
  });

  it('given a way to open tasks, when Alt+Enter is pressed on a link to a task, then the task is opened', () => {
    // Arrange
    const openTask = vi.fn();
    const links: NoteEditorLinks = {
      source: 'Plans.md',
      targets: new LinkTargets(['Plans.md']),
      headings: vi.fn(() => Promise.resolve([])),
      follow: vi.fn(),
      openTask,
    };
    const { view } = show({ text: `- [Buy paint](mosaic://task/${ID})`, links });
    view.dispatch({ selection: EditorSelection.cursor(5) });

    // Act
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));

    // Assert
    expect(openTask).toHaveBeenCalledWith(ID);
  });
});

describe("the editor and the phone's bar", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** What the editor is told is covered, the window keeping `scrollPaddingBottom` free at its bottom. */
  function kept(scrollPaddingBottom: string) {
    const style = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
      element === document.documentElement
        ? ({ scrollPaddingBottom } as CSSStyleDeclaration)
        : style(element, pseudo ?? undefined),
    );
    const { view } = show();
    const margins = view.state
      .facet(EditorView.coveredMargins)
      .map((covered) => covered(view))
      .filter((covered) => covered !== null);
    return { margins, view };
  }

  it('given a bar at the bottom of the window, when the caret is scrolled to, then it stays above the bar', () => {
    // Act
    const { margins, view } = kept('64px');

    // Assert
    expect(margins).toEqual([{ elt: view.dom, bottom: window.innerHeight - 64 }]);
  });

  it.each(['auto', '0px', ''])(
    'given no bar (“%s”), when the caret is scrolled to, then nothing is kept clear',
    (none) => {
      // Act
      const { margins } = kept(none);

      // Assert
      expect(margins).toEqual([]);
    },
  );
});
