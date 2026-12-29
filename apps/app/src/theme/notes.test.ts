// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseCss } from './testing/css';
import { appStylesheets, tokens } from './testing/tokens';

// What the look of the notes, the editor and the drawings depends on: jsdom applies no stylesheet, so these read the
// rules as written.

function rulesOf(name: string) {
  return parseCss(appStylesheets().find(({ file }) => file === name)?.css ?? '');
}

const NOTES = rulesOf('src/theme/notes.css');
const CANVAS = rulesOf('src/drawings/drawing-canvas.css');

/** What the rules that name exactly `selector` in their list declare inside `media`, a later one over an earlier. */
function declared(selector: string, media: string | null = null, rules = NOTES): Record<string, string> {
  return Object.fromEntries(
    rules
      .filter(
        (rule) =>
          rule.media === media &&
          rule.selector
            .replaceAll(/\s+/gu, ' ')
            .split(', ')
            .some((each) => each.trim() === selector),
      )
      .flatMap(({ declarations }) => declarations),
  );
}

const PHONE = '(width < 600px)';
const FINGER = '(pointer: coarse)';

describe('the panes of the notes', () => {
  it('given a phone, when the notes are drawn, then the tree is above the note, in one column', () => {
    // Act
    const layout = declared('.notes-layout', PHONE);

    // Assert
    expect(layout['grid-template-columns']).toBe('minmax(0, 1fr)');
  });

  it("given a wide window, when the notes are drawn, then the tree is a sidebar's width beside the note, a line between", () => {
    // Act
    const layout = declared('.notes-layout', '(width >= 1024px)');
    const pane = declared('.notes-pane');

    // Assert
    expect(layout['grid-template-columns']).toBe('var(--bf-size-sidebar) minmax(0, 1fr)');
    expect(pane['border-left']).toBe('1px solid var(--bf-border)');
  });

  it('given a conflict copy beside its note, when the window is under 1024 px, then one of the two shows at a time', () => {
    // Act
    const wide = declared('.notes-side-by-side');
    const narrow = declared('.notes-side-by-side', '(width < 1024px)');
    const hidden = declared(".notes-side-by-side[data-shown='note'] .notes-pane-copy", '(width < 1024px)');

    // Assert
    expect(wide['grid-template-columns']).toBe('minmax(0, 1fr) minmax(0, 1fr)');
    expect(narrow['grid-template-columns']).toBe('minmax(0, 1fr)');
    expect(hidden).toEqual({ display: 'none' });
  });
});

describe('the rows of the tree', () => {
  it.each(['.notes-file-name', '.notes-tree summary'])(
    'given a row, when drawn for a mouse and for a finger, then it is dense for one and a whole target for the other: %s',
    (row) => {
      // Act
      const mouse = declared(row);
      const finger = declared(row, FINGER);

      // Assert
      expect(mouse['min-height']).toBe('var(--bf-size-control-small)');
      expect(finger['min-height']).toBe('var(--bf-size-min-target)');
    },
  );

  it("given a row's actions, when drawn, then a mouse has the small button's height and a finger a whole target", () => {
    // Arrange
    const base = rulesOf('src/theme/base.css');

    // Act
    const mouse = declared('.notes-tree .notes-entry-actions button');
    const finger = declared('.notes-tree .notes-entry-actions button', FINGER);

    // Assert
    expect(declared('.button-small', null, base)['min-height']).toBe('var(--bf-size-control-small)');
    expect(mouse).not.toHaveProperty('min-height');
    expect(finger).toMatchObject({
      'min-width': 'var(--bf-size-min-target)',
      'min-height': 'var(--bf-size-min-target)',
    });
  });

  it('given the open file, when its row is drawn, then it is on the tone of what is selected', () => {
    // Act
    const row = declared(".notes-file:has(> [aria-current='page'])");

    // Assert
    expect(row).toEqual({ background: 'var(--bf-container)' });
  });
});

describe('the editor', () => {
  it("given CodeMirror's own rules, when its text is drawn, then its font and its caret are the app's", () => {
    // Act
    const text = declared('.note-editor-text .cm-editor .cm-scroller');
    const content = declared('.note-editor-text .cm-editor .cm-content');

    // Assert
    expect(text['font-family']).toBe('var(--bf-font-mono)');
    expect(content['caret-color']).toBe('var(--bf-text)');
  });

  it('given a selection, when drawn, then it is the tint of the accent under the text', () => {
    // Act
    const selection = declared('.note-editor-text .cm-content ::selection');

    // Assert
    expect(selection).toEqual({ color: 'var(--bf-text)', background: 'var(--bf-accent-tint)' });
  });

  it('given what `[[` suggests, when drawn, then it floats as a menu does, and the option chosen is marked', () => {
    // Act
    const tooltip = declared('.note-editor-text .cm-editor .cm-tooltip');
    const chosen = declared(
      '.note-editor-text .cm-editor .cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]',
    );

    // Assert
    expect(tooltip).toMatchObject({
      color: 'var(--bf-text)',
      background: 'var(--app-floating)',
      border: '1px solid var(--bf-border)',
      'box-shadow': 'var(--bf-shadow-1)',
    });
    expect(chosen).toEqual({ color: 'var(--bf-text)', background: 'var(--bf-container)' });
  });

  it('given "Attach a file", a label, when drawn, then it is as high as a button and has its corners', () => {
    // Act
    const mouse = declared('.note-attach label');
    const finger = declared('.note-attach label', FINGER);

    // Assert
    expect(mouse).toMatchObject({
      'min-height': 'var(--bf-size-control)',
      'border-radius': 'var(--app-radius-control)',
    });
    expect(finger).toEqual({ 'min-height': 'var(--bf-size-min-target)' });
  });
});

describe('what `[[` suggests, by pointer', () => {
  it.each([
    [null, '--bf-size-control-small'],
    [FINGER, '--bf-size-min-target'],
  ])('given an option (%s), when drawn, then its line is as high as its target', (media, height) => {
    // Arrange
    const px = (name: string) => Number.parseFloat(tokens('light')[name] ?? '');

    // Act
    const option = declared('.note-editor-text .cm-editor .cm-tooltip.cm-tooltip-autocomplete > ul > li', media);

    // Assert
    expect(Number(option['line-height']) * px('--bf-type-body-size')).toBe(px(height));
  });
});

describe('the canvas of a drawing', () => {
  it.each(['.drawing-canvas .excalidraw', '.drawing-canvas .excalidraw.theme--dark'])(
    "given Excalidraw's interface, when drawn, then it takes the app's accent and font: %s",
    (root) => {
      // Act
      const interfaceOf = declared(root, null, CANVAS);

      // Assert
      expect(interfaceOf).toMatchObject({
        '--color-primary': 'var(--bf-accent)',
        '--color-primary-light': 'var(--bf-accent-tint)',
        '--color-surface-primary-container': 'color-mix(in srgb, var(--bf-accent) 30%, var(--bf-background))',
        '--ui-font': 'var(--bf-font-sans)',
      });
    },
  );
});
