// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { parseCss } from './testing/css';
import { appStylesheets, appVariables } from './testing/tokens';

// The dialogs' frame is drawn by their role and `aria-modal`, whatever their class: these read which dialogs the app
// has, and the rules as written, as jsdom applies no stylesheet.

/** The app's sources, `apps/app/src`. */
const SRC = join(import.meta.dirname, '..');

const RULES = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/dialogs.css')?.css ?? '');

const COMPACT = '(width < 600px)';

/** A form or a detail, and a question. Excalidraw's own menus and windows have the same attributes, and its own look. */
const FORM = ":where([role='dialog'][aria-modal='true']:not(.excalidraw *))";
const QUESTION = ":where([role='alertdialog'][aria-modal='true']:not(.excalidraw *))";

interface Dialog {
  file: string;
  role: string;
  modal: boolean;
  classes: string[];
}

/** Each dialog of a component's source: an element whose role is written out. */
function dialogsIn(file: string, source: string): Dialog[] {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Dialog[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const written = new Map(
        node.attributes.properties.flatMap((attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.initializer !== undefined &&
          ts.isStringLiteral(attribute.initializer)
            ? [[attribute.name.getText(), attribute.initializer.text] as const]
            : [],
        ),
      );
      const role = written.get('role') ?? '';
      if (role === 'dialog' || role === 'alertdialog') {
        found.push({
          file,
          role,
          modal: written.get('aria-modal') === 'true',
          classes: (written.get('className') ?? '').split(' '),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

const DIALOGS = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
  .sort()
  .flatMap((file) => dialogsIn(file, readFileSync(join(SRC, file), 'utf8')));

/** The selectors of a list, cut at the commas in no parenthesis. */
function selectorsOf(selector: string): string[] {
  const found = [''];
  let depth = 0;
  for (const character of selector.replaceAll(/\s+/gu, ' ')) {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (character === ',' && depth === 0) {
      found.push('');
    } else {
      found.push((found.pop() ?? '') + character);
    }
  }
  return found.map((each) => each.trim());
}

/** What the rules for exactly `selector` declare inside `media`, a later one over an earlier. */
function declared(selector: string, media: string | null = null): Record<string, string> {
  return Object.fromEntries(
    RULES.filter((rule) => rule.media === media && selectorsOf(rule.selector).includes(selector)).flatMap(
      ({ declarations }) => declarations,
    ),
  );
}

describe("the app's dialogs", () => {
  it("given the app's sources, when every dialog is read, then all but two are modal by attribute", () => {
    // Act
    const inPlace = DIALOGS.filter(({ modal }) => !modal);

    // Assert
    expect(DIALOGS).toHaveLength(25);
    expect(inPlace.map(({ file, role, classes }) => [file, role, ...classes])).toEqual([
      ['app/MovedVault.tsx', 'alertdialog', ''],
      ['screens/TableView.tsx', 'dialog', 'view-table-menu'],
    ]);
  });

  it('given a modal dialog, when its layer is read, then it is on the ladder, above the navigation', () => {
    // Arrange
    const variables = appVariables('light');
    const layerOf = (value: string) => Number(variables[/^var\((--app-z-[\w-]+)\)$/u.exec(value)?.[1] ?? '']);
    const classes = new Set(DIALOGS.filter(({ modal }) => modal).flatMap((dialog) => dialog.classes));
    const rules = appStylesheets().flatMap(({ css }) => parseCss(css));

    // Act
    const layers = rules
      .filter(({ selector }) =>
        selectorsOf(selector).some((each) => classes.has(/\.([\w-]+)$/u.exec(each)?.[1] ?? 'none')),
      )
      .flatMap(({ declarations }) => declarations)
      .filter(([property]) => property === 'z-index')
      .map(([, value]) => value);

    // Assert: each dialog has the class that puts it on the ladder, and those with a place of their own have more.
    expect(DIALOGS.filter(({ modal, classes: own }) => modal && !own.includes('shell-dialog'))).toEqual([]);
    expect(declared('.shell-dialog')['z-index']).toBe('var(--app-z-dialog)');
    expect(declared('.history-panel')['z-index']).toBe('var(--app-z-history)');
    expect(declared('.history-panel .shell-dialog')['z-index']).toBe('var(--app-z-history-question)');
    expect(declared('.image-export')['z-index']).toBe('var(--app-z-export)');
    expect(layers.filter((value) => !(layerOf(value) > Number(variables['--app-z-nav'])))).toEqual([]);
  });
});

describe("a dialog's frame", () => {
  it.each([
    ['a form', FORM],
    ['a question', QUESTION],
  ])('given %s, when drawn, then it is a card in the middle, inside the window, over the scrim', (_, selector) => {
    // Act
    const frame = declared(selector);

    // Assert
    expect(frame).toMatchObject({
      position: 'fixed',
      inset: '0',
      margin: 'auto',
      height: 'fit-content',
      background: 'var(--app-floating)',
      'border-radius': 'var(--bf-radius-dialog)',
      'min-width': '280px',
      'max-width': 'var(--bf-size-dialog-max)',
      'overflow-y': 'auto',
      padding: 'var(--bf-space-24)',
    });
    expect(frame['box-shadow']).toMatch(/, 0 0 0 100vmax var\(--app-scrim\)$/u);
    expect(frame['max-height']).toMatch(/^calc\(100dvh - 2 \* var\(--bf-space-24\)/u);
  });

  it('given a phone, when a form is drawn, then it is the whole window', () => {
    // Act
    const form = declared(FORM, COMPACT);

    // Assert
    expect(form).toMatchObject({
      inset: '0',
      height: 'auto',
      'max-width': 'none',
      'max-height': 'none',
      'border-radius': '0',
    });
  });

  it('given a phone, when a question is drawn, then it is a sheet at the bottom, clear of the safe area', () => {
    // Act
    const question = declared(QUESTION, COMPACT);

    // Assert
    expect(question).toMatchObject({
      inset: 'auto 0 0',
      'max-width': 'none',
      'border-radius': 'var(--bf-radius-dialog) var(--bf-radius-dialog) 0 0',
    });
    expect(question['padding-bottom']).toContain('env(safe-area-inset-bottom)');
  });

  it('given a dialog or a question inside one, when its title is drawn, then it is the headline', () => {
    // Act
    const title = declared('.shell-dialog > :is(h2, h3):first-child');

    // Assert
    expect(title.font).toBe(
      'var(--bf-type-headline-weight) var(--bf-type-headline-size) / var(--bf-type-headline-height) var(--bf-font-sans)',
    );
  });

  it("given a rule by a dialog's attributes, when read, then it leaves Excalidraw's own dialogs alone", () => {
    // Act
    const byAttribute = RULES.flatMap(({ selector }) => selectorsOf(selector)).filter((each) =>
      each.includes('[aria-modal'),
    );

    // Assert
    expect(byAttribute).not.toHaveLength(0);
    expect(byAttribute.filter((each) => !each.includes(':not(.excalidraw *)'))).toEqual([]);
  });
});

describe("a dialog's actions", () => {
  it('given a wide window, when drawn, then they stand in a row at its end', () => {
    // Act
    const actions = declared('.shell-dialog-actions');

    // Assert
    expect(actions).toMatchObject({ display: 'flex', 'flex-wrap': 'wrap', 'justify-content': 'flex-end' });
  });

  it('given a phone, when drawn, then each takes a line of its own, the one that submits last', () => {
    // Act
    const actions = declared('.shell-dialog-actions', COMPACT);
    const primary = declared(".shell-dialog-actions > button[type='submit']", COMPACT);

    // Assert
    expect(actions).toMatchObject({ 'flex-direction': 'column', 'align-items': 'stretch' });
    expect(primary.order).toBe('1');
  });
});

describe('the vault-moved question', () => {
  it('given it stands in its notice, when drawn, then it is a card there', () => {
    // Act
    const question = declared(".moved-vault [role='alertdialog']");

    // Assert
    expect(question).toMatchObject({
      background: 'var(--app-floating)',
      border: '1px solid var(--bf-border)',
      'border-radius': 'var(--bf-radius-card)',
    });
    expect(question.position).toBeUndefined();
  });
});
