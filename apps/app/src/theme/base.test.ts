// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { declaredFor, parseCss, selectorsOf } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What every screen stands on. jsdom applies no stylesheet, so these read the rules as written: the ones whose loss no
// screen's own test would notice.

const BASE = appStylesheets().find(({ file }) => file === 'src/theme/base.css')?.css ?? '';

/** What the base's rules for exactly `selector` declare inside `media`; it throws when there is none. */
function declared(selector: string, media: string | null = null): Record<string, string> {
  return declaredFor(parseCss(BASE), selector, media);
}

/** A type role as its two declarations, in one of its sizes. */
function role(name: string, size = ''): Record<string, string> {
  return {
    font:
      `var(--bf-type-${name}-weight) var(--bf-type-${name}-size${size}) / var(--bf-type-${name}-height${size}) ` +
      'var(--bf-font-sans)',
    'letter-spacing': `var(--bf-type-${name}-tracking)`,
  };
}

/** The place in the base of the last rule for exactly `selector`, inside `media`: of two that weigh the same, the later wins. */
function lastRule(selector: string, media: string | null = null): number {
  return parseCss(BASE).findLastIndex((rule) => rule.media === media && selectorsOf(rule).includes(selector));
}

const COARSE = '(pointer: coarse)';
/** The row of a checkbox or a radio, which is what is clicked. */
const CHOICE = "label:where(:has(> input:is([type='checkbox'], [type='radio'])))";
const CONTROLS = ['button', 'select', 'input', 'textarea'];

describe('the focus', () => {
  it("given the base stylesheet, when a control takes keyboard focus, then it draws Bifrost's ring", () => {
    // Act
    const ring = declared(':focus-visible');

    // Assert
    expect(ring).toEqual({ outline: 'var(--bf-focus-ring)', 'outline-offset': 'var(--bf-size-focus-offset)' });
  });

  it('given every stylesheet, when a rule takes an outline away, then one beside it draws it for the keyboard', () => {
    // Act
    const without = appStylesheets().flatMap(({ file, css }) => {
      const rules = parseCss(css);
      const ringed = new Set(rules.flatMap(selectorsOf).filter((selector) => selector.endsWith(':focus-visible')));
      return rules
        .filter(({ declarations }) =>
          declarations.some(
            ([property, value]) =>
              /^outline(?:-style|-width)?$/u.test(property) && /^(?:none|0(?:px)?)(?: |$)/u.test(value),
          ),
        )
        .flatMap(selectorsOf)
        .filter((selector) => !ringed.has(`${selector.replace(/:focus$/u, '')}:focus-visible`))
        .map((selector) => `${file}: ${selector}`);
    });

    // Assert
    expect(without).toEqual([]);
  });

  it.each([
    "input:not([type='checkbox'], [type='radio']):focus-visible",
    'select:focus-visible',
    'textarea:focus-visible',
  ])('given a field, when focused, then its ring is on its own edge: %s', (selector) => {
    // Act
    const ring = declared(selector);

    // Assert
    expect(ring).toEqual({ 'outline-offset': 'calc(-1 * var(--bf-size-focus-ring))' });
  });
});

describe('the controls', () => {
  it.each(CONTROLS)('given a mouse, when a %s is drawn, then it is as high as a control', (control) => {
    // Act
    const drawn = declared(control);

    // Assert
    expect(drawn['min-height']).toBe('var(--bf-size-control)');
  });

  it.each([...CONTROLS, '.button-small', CHOICE])(
    'given a coarse pointer, when a control is drawn, then it is at least the minimum target: %s',
    (control) => {
      // Act
      const drawn = declared(control, COARSE);

      // Assert
      expect(drawn['min-height']).toBe('var(--bf-size-min-target)');
      // The two weigh the same.
      expect(lastRule(control, COARSE)).toBeGreaterThan(lastRule(control));
    },
  );

  it.each([
    ['button', 'var(--app-radius-control)'],
    ['input', 'var(--bf-radius-field)'],
    ['select', 'var(--bf-radius-field)'],
    ['textarea', 'var(--bf-radius-field)'],
  ])('given a button and a field, when drawn, then the one is a pill and the other is not: %s', (control, radius) => {
    // Act
    const drawn = declared(control);

    // Assert
    expect(drawn['border-radius']).toBe(radius);
  });

  it.each([
    ['notes.css', '.search-result', '0'],
    ['notes.css', '.notes-file-name', 'var(--bf-radius-field)'],
    ['notes.css', '.notes-backlink-context', 'var(--bf-radius-field)'],
    ['projects.css', '.task-card-open', 'var(--bf-radius-field)'],
    ['projects.css', '.task-card-link', 'var(--bf-radius-field)'],
    ['grids.css', '.view-table-header', 'var(--bf-radius-field)'],
    ['grids.css', '.roadmap-title button', 'var(--bf-radius-field)'],
  ])('given a button that reads as a text, when drawn, then it is no pill: %s %s', (name, selector, radius) => {
    // Arrange
    const css = appStylesheets().find(({ file }) => file === `src/theme/${name}`)?.css ?? '';

    // Act
    const drawn = parseCss(css).filter((rule) => selectorsOf(rule).includes(selector));

    // Assert
    expect(drawn.flatMap(({ declarations }) => declarations)).toContainEqual(['border-radius', radius]);
  });

  it("given a file of the notes' tree, when its actions are drawn, then they are pills beside its name, which is not", () => {
    // Arrange
    const css = appStylesheets().find(({ file }) => file === 'src/theme/notes.css')?.css ?? '';

    // Act
    const actions = parseCss(css).filter(({ selector }) => selector === '.notes-tree .notes-entry-actions button');

    // Assert
    // The name's rule does not reach the actions, whose own leaves them the base's corners.
    expect(actions).not.toHaveLength(0);
    expect(actions.flatMap(({ declarations }) => declarations).map(([property]) => property)).not.toContain(
      'border-radius',
    );
    expect(parseCss(css).filter(({ selector }) => selector.includes('.notes-file button'))).toEqual([]);
  });

  it("given a calendar's event, when drawn, then it keeps its duration's height and not a control's", () => {
    // Arrange
    const calendar = appStylesheets().find(({ file }) => file === 'src/theme/calendar.css')?.css ?? '';

    // Act
    const entry = parseCss(calendar).filter(({ selector }) => selector === 'button.calendar-entry');

    // Assert
    expect(entry.flatMap(({ declarations }) => declarations)).toContainEqual(['min-height', '0']);
  });

  it("given the week's days, when headed by buttons, then the hours beside them start as low", () => {
    // Arrange
    const calendar = appStylesheets().find(({ file }) => file === 'src/theme/calendar.css')?.css ?? '';

    // Act
    const grid = parseCss(calendar).filter(({ selector }) => selector === '.calendar-time-grid');

    // Assert
    // Lower than a button's least height, the days' columns would slide under the hours' axis.
    expect(grid.flatMap(({ declarations }) => declarations)).toContainEqual([
      '--calendar-head',
      'var(--bf-size-min-target)',
    ]);
  });

  it("given the week's all-day entries, when stacked, then each has a line and the room around it", () => {
    // Arrange
    const calendar = appStylesheets().find(({ file }) => file === 'src/theme/calendar.css')?.css ?? '';

    // Act
    const grid = parseCss(calendar).filter(({ selector }) => selector === '.calendar-time-grid');

    // Assert
    // Less than an entry and its gap, the last of a few would lie on the line above the hours.
    expect(grid.flatMap(({ declarations }) => declarations)).toContainEqual([
      '--calendar-all-day-row',
      'calc(var(--bf-type-body-height) + var(--bf-space-8))',
    ]);
  });

  it("given a drawing's canvas, when Excalidraw draws its controls, then the base's are taken back", () => {
    // Act
    const rules = parseCss(BASE);
    const back = rules.findIndex(({ selector }) => selector.startsWith(':where(.excalidraw)'));
    const controls = rules.findLastIndex((rule) => selectorsOf(rule).some((selector) => CONTROLS.includes(selector)));

    // Assert
    expect(rules[back]?.declarations).toContainEqual(['all', 'revert']);
    // Every element the base draws, but for the page's own.
    const elements = new Set(
      rules
        .slice(0, back)
        .flatMap(selectorsOf)
        .map((selector) => /^(?::where\([a-z]+\) )?([a-z]+\d?)(?![\w-])/u.exec(selector)?.[1] ?? 'body')
        .filter((element) => element !== 'body'),
    );
    const listed =
      /:is\((.+)\)$/su
        .exec(rules[back]?.selector ?? '')?.[1]
        ?.split(',')
        .map((element) => element.trim()) ?? [];
    expect([...elements].filter((element) => !listed.includes(element))).toEqual([]);
    // They weigh the same: the later one wins.
    expect(back).toBeGreaterThan(controls);
  });

  it('given a submit button, when drawn, then it is filled with the accent', () => {
    // Act
    const drawn = declared("button:where([type='submit'])");

    // Assert
    expect(drawn).toMatchObject({ background: 'var(--bf-accent)', color: 'var(--bf-on-accent)' });
  });

  it('given a primary button that submits nothing, when drawn, then it is the submit button, and a destructive one still wins', () => {
    // Arrange
    // As light as an element: `.button-danger`, a class, wins over it.
    const primary = 'button:where(.button-primary)';

    // Act
    const drawn = declared(primary);
    const hovered = declared('button:where(.button-primary:hover:not(:disabled))');

    // Assert
    expect(drawn).toMatchObject({ background: 'var(--bf-accent)', color: 'var(--bf-on-accent)' });
    expect(drawn).toEqual(declared("button:where([type='submit'])"));
    expect(hovered).toEqual({ background: 'var(--app-accent-hover)' });
    expect(hovered).toEqual(declared("button:where([type='submit']:hover:not(:disabled))"));
    // The two weigh as much as a button at rest and under the pointer: the later ones win.
    expect(lastRule(primary)).toBeGreaterThan(lastRule('button:where(:hover:not(:disabled))'));
    expect(lastRule('button:where(:disabled)')).toBeGreaterThan(lastRule(primary));
    // A bare class would weigh as much as the destructive one.
    expect(lastRule('.button-primary')).toBe(-1);
  });

  it('given a destructive button, when drawn, then it is filled with the error colour', () => {
    // Act
    const drawn = declared('.button-danger');

    // Assert
    expect(drawn).toMatchObject({ background: 'var(--bf-error)', color: 'var(--bf-on-error)' });
  });

  it.each([
    ':is(.event-form, .task-detail) > .shell-dialog-actions > .button-danger',
    ':is(.note-header, .drawing-actions) > .button-danger',
  ])('given a deletion that asks nothing, beside the other actions, when drawn, then it is outlined: %s', (button) => {
    // Act
    const drawn = declared(button);
    const hovered = declared(`${button}:hover:not(:disabled)`);

    // Assert
    expect(drawn).toEqual({ color: 'var(--bf-error)', background: 'transparent', 'border-color': 'currentColor' });
    expect(hovered).toEqual({ background: 'var(--app-hover-surface)' });
  });

  it('given a quiet button, when hovered, then its tone shows on whatever surface it stands', () => {
    // Act
    const hovered = declared('.button-quiet:where(:hover:not(:disabled))');

    // Assert
    expect(hovered).toEqual({ background: 'var(--app-hover-surface)' });
  });

  it('given a checkbox or a radio, when drawn, then it is not stretched to the height of a field', () => {
    // Arrange
    const rules = parseCss(BASE);
    const box = "input:where([type='checkbox'], [type='radio'])";

    // Act
    const drawn = declared(box);
    const last = (selector: string) => rules.findLastIndex((rule) => selectorsOf(rule).includes(selector));

    // Assert
    expect(drawn).toMatchObject({ 'min-height': '0', 'accent-color': 'var(--bf-accent)' });
    // The two weigh the same: the later one wins, at a coarse pointer too.
    expect(last(box)).toBeGreaterThan(last('input'));
  });

  it("given a field's hint, when drawn, then it is in the quiet colour", () => {
    // Act
    const drawn = declared('::placeholder');

    // Assert
    expect(drawn).toEqual({ color: 'var(--bf-muted)', opacity: '1' });
  });
});

describe("a form's column", () => {
  it('given a paragraph in it, when drawn, then its rule weighs as an element and comes after the one it changes', () => {
    // Act
    const place = lastRule(':where(.registration, .sign-in-form) > p');

    // Assert
    // As light as it is, a class of the paragraph wins; only the order puts it over the element's rule.
    expect(place).toBeGreaterThan(lastRule('p'));
  });
});

describe('the messages', () => {
  it("given a field's error, when drawn, then it is in the error colour", () => {
    // Act
    const drawn = declared('.field-error');

    // Assert
    expect(drawn).toMatchObject({ color: 'var(--bf-error)', ...role('small') });
  });

  it('given an error and a status, when drawn, then the one is in the error colour and the other quiet', () => {
    // Act
    const error = declared(":where([role='alert']:not(:empty))");
    const status = declared(":where([role='status']:not(:empty))");

    // Assert
    expect(error).toEqual({ color: 'var(--bf-error)', ...role('body-strong') });
    expect(status).toEqual({ color: 'var(--bf-muted)' });
  });
});

describe('the type', () => {
  it('given a page title, when the window is under 600 px, then it is the headline, the medium display from 600 px and the full display from 1024 px', () => {
    // Act
    const compact = declared('h1');
    const medium = declared('h1', '(width >= 600px)');
    const expanded = declared('h1', '(width >= 1024px)');
    const order = parseCss(BASE)
      .filter((rule) => selectorsOf(rule).includes('h1'))
      .map(({ media }) => media);

    // Assert
    expect(compact).toMatchObject(role('headline'));
    expect(medium).toEqual(role('display', '-medium'));
    expect(expanded).toEqual(role('display'));
    // Both hold from 1024 px: the later one wins.
    expect(order.indexOf('(width >= 1024px)')).toBeGreaterThan(order.indexOf('(width >= 600px)'));
  });

  it.each([
    ['body', 'body'],
    ['h2', 'headline'],
    ['h3', 'title'],
  ])('given the %s, when drawn, then it is in the %s role', (element, name) => {
    // Act
    const drawn = declared(element);

    // Assert
    expect(drawn).toMatchObject(role(name));
  });
});

describe('the motion', () => {
  it('given reduced motion, when anything animates, then it does not', () => {
    // Act
    const all = ['*', '*::before', '*::after'].map((selector) =>
      declared(selector, '(prefers-reduced-motion: reduce)'),
    );

    // Assert
    // Without the force any selector would win over `*`.
    const still = { 'transition-duration': '0s !important', 'animation-duration': '0s !important' };
    expect(all).toEqual([still, still, still]);
  });
});
