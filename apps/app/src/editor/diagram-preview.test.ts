import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { forceParsing, syntaxTreeAvailable } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DIAGRAM_COLORS } from '../diagrams/mermaid';
import { diagramExport, diagramPreview, diagramTheme } from './diagram-preview';
import { livePreview } from './live-preview';

// Pele failing on its own, for the test that needs it.
const failing = vi.hoisted(() => ({ on: false }));

vi.mock('../diagrams/mermaid', async (original) => {
  const actual = await original<typeof import('../diagrams/mermaid')>();
  return {
    ...actual,
    renderMermaid: (text: string, theme: 'light' | 'dark') => {
      if (failing.on) {
        throw new Error('Pele failed');
      }
      return actual.renderMermaid(text, theme);
    },
  };
});

const views: EditorView[] = [];

afterEach(() => {
  failing.on = false;
  for (const view of views.splice(0)) {
    view.destroy();
  }
  document.body.replaceChildren();
});

const theming = new Compartment();

function editor(
  doc: string,
  cursor: number,
  theme: 'light' | 'dark' = 'light',
  onExport: ((source: string) => void) | null = null,
): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreview,
        diagramPreview,
        theming.of(diagramTheme.of(theme)),
        diagramExport.of(onExport),
      ],
    }),
  });
  views.push(view);
  // The parser works in time slices: on a busy host the first render may come before it reached the end, and the
  // live preview then shows Markdown as typed until it does. Parse it all now, so what a test reads is settled.
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

function lines(view: EditorView): string[] {
  return [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);
}

function diagrams(view: EditorView): HTMLElement[] {
  return [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-diagram')];
}

/** The diagram's image shown now. */
function imageOf(view: EditorView): HTMLImageElement {
  const image = view.contentDOM.querySelector<HTMLImageElement>('.cm-diagram img');
  if (image === null) {
    throw new Error('No diagram shown.');
  }
  return image;
}

async function shownImage(view: EditorView): Promise<HTMLImageElement> {
  return vi.waitFor(() => imageOf(view));
}

function svgOf(image: HTMLImageElement): string {
  return decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1));
}

const BLOCK = '```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```';
const NOTE = `# Plan\n\n${BLOCK}\n\nAfter the diagram.`;

describe('diagramPreview (UC-25 step 2, FR-DG-01)', () => {
  it('given a Mermaid block and the cursor elsewhere, when shown, then the diagram shows in place of the block', async () => {
    // Act
    const view = editor(NOTE, NOTE.length);

    // Assert
    const image = await shownImage(view);
    expect(image.alt).toBe('Mermaid diagram');
    expect(svgOf(image)).toContain('>Start</text>');
    expect(lines(view)).toEqual(['Plan', '', '', 'After the diagram.']);
    expect(diagrams(view)).toHaveLength(1);
  });

  it('given the cursor in the block, when shown, then its text shows as typed with the diagram below it', async () => {
    // Act
    const view = editor(NOTE, NOTE.indexOf('A[Start]'));

    // Assert
    await shownImage(view);
    expect(lines(view)).toEqual([
      'Plan',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Start] --> B[Done]',
      '```',
      '',
      'After the diagram.',
    ]);
    const below = diagrams(view)[0];
    expect(below?.previousElementSibling?.textContent).toBe('```');
  });

  it('given the cursor moving into the block, when it moves, then the block’s text shows to be edited', async () => {
    // Arrange
    const view = editor(NOTE, NOTE.length);
    await shownImage(view);

    // Act
    view.dispatch({ selection: EditorSelection.cursor(NOTE.indexOf('flowchart')) });

    // Assert
    expect(lines(view)).toContain('flowchart LR');
  });

  it('given the cursor leaving the block, when it leaves, then the diagram takes the block’s place again', async () => {
    // Arrange
    const view = editor(NOTE, NOTE.indexOf('flowchart'));
    await shownImage(view);

    // Act
    view.dispatch({ selection: EditorSelection.cursor(0) });

    // Assert
    expect(lines(view)).not.toContain('flowchart LR');
    expect(diagrams(view)).toHaveLength(1);
  });

  it.each([
    ['another language', '```js\nflowchart LR\n  A --> B\n```'],
    ['a block in a quote', '> ```mermaid\n> flowchart LR\n>   A --> B\n> ```'],
    ['an empty block', '```mermaid\n\n```'],
    ['an unclosed block', 'end\n```mermaid\nflowchart LR\n  A --> B'],
  ])('given %s, when shown with the cursor elsewhere, then its text stays', (_, block) => {
    // Act
    const view = editor(`${block}\n\nend`, 0);

    // Assert
    expect(diagrams(view)).toHaveLength(0);
    // A quote's marks are hidden on lines without the cursor.
    expect(lines(view)).toContain((block.split('\n')[1] ?? '').replace(/^> /u, ''));
  });

  it('given a Mermaid block in a list item, when shown, then its indentation is not part of the diagram', async () => {
    // Arrange
    const doc = '- item\n\n  ```mermaid\n  flowchart LR\n    A[Indented] --> B\n  ```\n\nend';

    // Act
    const view = editor(doc, doc.length);

    // Assert
    expect(svgOf(await shownImage(view))).toContain('>Indented</text>');
  });

  it('given an unclosed block being typed, when shown, then the diagram shows below what is typed so far', async () => {
    // Arrange
    const doc = '```mermaid\nflowchart LR\n  A[Typed] --> B';

    // Act
    const view = editor(doc, doc.length);

    // Assert
    expect(svgOf(await shownImage(view))).toContain('>Typed</text>');
    expect(lines(view)).toContain('flowchart LR');
  });
});

describe('diagramPreview as the block is edited (UC-25 step 3)', () => {
  it('given the block edited, when the typing pauses, then the diagram below it is drawn again', async () => {
    // Arrange
    const view = editor(NOTE, NOTE.indexOf('B[Done]'));
    const before = await shownImage(view);
    const at = NOTE.indexOf('Done');

    // Act
    view.dispatch({ changes: { from: at, to: at + 'Done'.length, insert: 'Finished' } });

    // Assert
    await vi.waitFor(() => {
      expect(svgOf(imageOf(view))).toContain('>Finished</text>');
    });
    expect(diagrams(view)).toHaveLength(1);
    expect(svgOf(before)).toContain('>Done</text>');
  });

  it('given text typed elsewhere in the note, when it changes, then the diagram is kept as it is', async () => {
    // Arrange
    const view = editor(NOTE, NOTE.length);
    const image = await shownImage(view);

    // Act
    view.dispatch({ changes: { from: NOTE.length, insert: ' More.' } });

    // Assert
    expect(view.contentDOM.querySelector('.cm-diagram img')).toBe(image);
  });

  it('given a device too busy to parse the note in time, when text is typed elsewhere, then the diagram is kept until the parse ends', async () => {
    // Arrange: CodeMirror parses an edit for 20 ms of the clock; a clock leaping a second at each look cuts it short,
    // as a busy device does.
    const view = editor(NOTE, NOTE.length);
    const image = await shownImage(view);
    let leap = 0;
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + (leap += 1000));

    // Act
    view.dispatch({ changes: { from: 0, insert: 'Intro.\n\n' } });
    clock.mockRestore();

    // Assert
    expect(syntaxTreeAvailable(view.state)).toBe(false);
    expect(view.contentDOM.querySelector('.cm-diagram img')).toBe(image);
    await vi.waitFor(() => {
      expect(syntaxTreeAvailable(view.state)).toBe(true);
    });
    expect(diagrams(view)).toHaveLength(1);
    expect(imageOf(view)).toBe(image);
  });
});

describe('diagramPreview errors (UC-25 AF-01, FR-DG-02)', () => {
  it('given invalid diagram text, when shown, then the error shows in place of the diagram and the rest of the note as usual', async () => {
    // Arrange
    const doc = '# Plan\n\n```mermaid\nflowchart LR\n  A --> [[[\n```\n\nSome **bold** after.';

    // Act
    const view = editor(doc, 0);

    // Assert
    const error = await vi.waitFor(() => {
      const status = view.contentDOM.querySelector('.cm-diagram [role="status"]');
      expect(status).not.toBeNull();
      return status;
    });
    expect(error?.textContent).toContain('Parse error');
    expect(lines(view)).toEqual(['# Plan', '', '', 'Some bold after.']);
    expect(view.contentDOM.querySelector('.cm-md-strong')?.textContent).toBe('bold');
  });

  it('given Pele failing on its own, when shown and typed in, then the editor goes on working', async () => {
    // Arrange
    failing.on = true;
    const view = editor(NOTE, 0);
    await vi.waitFor(() => {
      expect(view.contentDOM.querySelector('.cm-diagram [role="status"]')?.textContent).toContain(
        'This diagram cannot be drawn',
      );
    });

    // Act
    view.dispatch({ changes: { from: 0, insert: 'Typed ' }, selection: EditorSelection.cursor(6) });

    // Assert
    expect(view.state.doc.line(1).text).toBe('Typed # Plan');
  });
});

describe('diagramPreview colors (UC-25 AF-02, FR-DG-03)', () => {
  it('given the theme switched, when the editor is told, then the diagram is drawn in the new theme’s colors', async () => {
    // Arrange
    const view = editor(NOTE, NOTE.length, 'light');
    expect(svgOf(await shownImage(view))).toContain(`--pele-fg:${DIAGRAM_COLORS.light.fg};`);

    // Act
    view.dispatch({ effects: theming.reconfigure(diagramTheme.of('dark')) });

    // Assert
    await vi.waitFor(() => {
      expect(svgOf(imageOf(view))).toContain(`--pele-fg:${DIAGRAM_COLORS.dark.fg};`);
    });
  });
});

describe('diagramPreview: exporting a diagram (UC-27 step 1)', () => {
  it('given a way to export, when a diagram shows, then its action exports its text and leaves the cursor where it was', async () => {
    // Arrange
    const onExport = vi.fn();
    const view = editor(NOTE, NOTE.length, 'light', onExport);
    await shownImage(view);
    const button = view.contentDOM.querySelector<HTMLButtonElement>('.cm-diagram button.note-diagram-export');

    // Act
    button?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    button?.click();

    // Assert
    expect(onExport).toHaveBeenCalledWith('flowchart LR\n  A[Start] --> B[Done]');
    expect(view.state.selection.main.head).toBe(NOTE.length);
    expect(lines(view)).not.toContain('flowchart LR');
  });

  it('given no way to export, when a diagram shows, then no export is offered', async () => {
    // Act
    const view = editor(NOTE, NOTE.length);
    await shownImage(view);

    // Assert
    expect(view.contentDOM.querySelector('.cm-diagram button')).toBeNull();
  });
});
