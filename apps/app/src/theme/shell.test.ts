// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { declaredFor, parseCss, selectorsOf } from './testing/css';
import { appStylesheets } from './testing/tokens';

// The shell's place by the window's width: jsdom applies no stylesheet, so these read the rules as written.

const RULES = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/shell.css')?.css ?? '');

const COMPACT = '(width < 600px)';
const FLOATING = '(width >= 600px)';
const RAIL = '(600px <= width < 1024px)';
const SIDEBAR = '(width >= 1024px)';

/** The entries of the navigation: each link and the way out. */
const ENTRIES = [
  '.shell-notes',
  '.shell-projects',
  '.shell-trash',
  '.shell-settings',
  '.shell-account',
  '.shell-sign-in',
  '.shell-sign-out',
];

/** What the rules that name exactly `selector` in their list declare inside `media`; it throws when there is none. */
function declared(selector: string, media: string | null = null): Record<string, string> {
  return declaredFor(RULES, selector, media);
}

describe('the current place', () => {
  it('given it under the pointer, when drawn, then it keeps its tone over the one of what is hovered', () => {
    // Arrange
    const place = (selector: string) => RULES.findIndex((rule) => selectorsOf(rule).includes(selector));
    // The two weigh the same: an element, a class, and two conditions.
    const hovered = '.shell-header :is(a, button):hover:not(:disabled)';
    const current = ".shell-header :is(a, button)[aria-current='page']:hover";

    // Act
    const tone = declared(current);

    // Assert
    expect(tone).toEqual({ color: 'var(--bf-text)', 'background-color': 'var(--bf-container)' });
    expect(place(current)).toBeGreaterThan(place(hovered));
    expect(place(hovered)).toBeGreaterThan(-1);
  });
});

describe('the shell on a phone', () => {
  it('given a window under 600 px, when the links are drawn, then they are a bar at its bottom that scrolls sideways', () => {
    // Act
    const bar = declared('.shell-nav', COMPACT);

    // Assert
    expect(bar).toMatchObject({
      position: 'fixed',
      inset: 'auto 0 0',
      'z-index': 'var(--app-z-nav)',
      'overflow-x': 'auto',
      'padding-bottom': 'env(safe-area-inset-bottom)',
    });
    expect(bar.height).toBe('calc(var(--app-bar) + env(safe-area-inset-bottom))');
  });

  it('given the bar, when the page ends or the focus moves under it, then there is room for its height', () => {
    // Arrange
    const room = 'calc(var(--app-bar) + env(safe-area-inset-bottom))';

    // Act
    const shell = declared('.shell', COMPACT);
    const root = declared(':root:has(.shell-nav:not(.shell-nav-single))', COMPACT);

    // Assert
    expect(shell['padding-bottom']).toBe(room);
    expect(root['scroll-padding-bottom']).toBe(room);
  });

  it('given one link alone, when drawn on a phone, then it is in the strip and no room is kept for a bar', () => {
    // Act
    const single = declared('.shell-nav-single', COMPACT);
    const shell = declared('.shell:has(.shell-nav-single)', COMPACT);

    // Assert
    expect(single.position).toBe('static');
    expect(shell['padding-bottom']).toBe('env(safe-area-inset-bottom)');
  });
});

describe('the shell in a wider window', () => {
  it.each([
    [RAIL, 'var(--app-rail)'],
    [SIDEBAR, 'var(--bf-size-sidebar)'],
  ])('given a window %s, when the header is drawn, then it is as wide as its form', (media, width) => {
    // Act
    const header = declared('.shell-header', media);

    // Assert
    expect(header.width).toBe(width);
  });

  it('given a window too short for the links, when the header is drawn, then it stays and scrolls on its own', () => {
    // Act
    const header = declared('.shell-header', FLOATING);

    // Assert
    expect(header).toMatchObject({ position: 'sticky', top: '0', height: '100dvh', 'overflow-y': 'auto' });
  });
});

describe('the shell everywhere', () => {
  it.each([...ENTRIES, '.shell-title', '.shell-theme select'])(
    'given any pointer, when %s is drawn, then it is at least the minimum target high',
    (selector) => {
      // Act
      const drawn = declared(selector);

      // Assert
      expect(drawn['min-height']).toBe('var(--bf-size-min-target)');
    },
  );

  it('given the current place, when drawn, then a mark says it beside its tone', () => {
    // Act
    const mark = declared(".shell-header [aria-current='page']::before");

    // Assert
    expect(mark).toMatchObject({ content: "''", background: 'var(--bf-accent)' });
  });

  it('given any width, when the header is drawn, then it keeps its box', () => {
    // Act
    const displays = RULES.filter(({ selector }) =>
      selectorsOf({ selector }).some((each) => each.endsWith('shell-header')),
    )
      .flatMap(({ declarations }) => declarations)
      .filter(([property]) => property === 'display')
      .map(([, value]) => value);

    // Assert
    expect(displays).not.toHaveLength(0);
    expect(displays.filter((value) => /^(?:none|contents)$/u.test(value))).toEqual([]);
  });
});

describe('a question over the shell', () => {
  it("given the phone's bar, when a question opens at the window's bottom, then it is over the bar", () => {
    // Arrange
    const dialogs = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/dialogs.css')?.css ?? '');

    // Act
    const [first] = dialogs.filter(({ selector }) => selector === '.shell-dialog');

    // Assert
    expect(Object.fromEntries(first?.declarations ?? [])['z-index']).toBe('var(--app-z-dialog)');
  });
});
