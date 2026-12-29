// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { declaredFor, parseCss, selectorsOf } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of the projects, their boards, the tasks and the milestones depends on: jsdom applies no stylesheet, so
// these read the rules as written.

function rulesOf(name: string) {
  return parseCss(appStylesheets().find(({ file }) => file === name)?.css ?? '');
}

const PROJECTS = rulesOf('src/theme/projects.css');
const SHELL = rulesOf('src/theme/shell.css');

/** What the rules that name exactly `selector` in their list declare inside `media`; it throws when there is none. */
function declared(selector: string, media: string | null = null, rules = PROJECTS): Record<string, string> {
  return declaredFor(rules, selector, media);
}

const PHONE = '(width < 600px)';
const FINGER = '(pointer: coarse)';

describe('the board', () => {
  it('given a phone, when the board is drawn, then its columns scroll sideways inside it, one stop each', () => {
    // Act
    const wide = declared('.board-columns');
    const columns = declared('.board-columns', PHONE);
    const column = declared('.board-column', PHONE);

    // Assert
    expect(wide).toMatchObject({ 'grid-auto-flow': 'column', 'overflow-x': 'auto' });
    expect(wide).not.toHaveProperty('scroll-snap-type');
    expect(columns['scroll-snap-type']).toBe('x mandatory');
    expect(column['scroll-snap-align']).toBe('start');
  });

  it('given a narrow window, when the board is drawn, then a column holds its four actions on one line', () => {
    // Act
    const wide = declared('.board-columns');
    const phone = declared('.board-columns', PHONE);

    // Assert
    expect(wide['grid-auto-columns']).toBe('minmax(16.5rem, 1fr)');
    expect(phone['grid-auto-columns']).toBe('calc(100% - var(--bf-space-24))');
  });

  it('given a phone, when the rows of buttons above the board are drawn, then they stand closer', () => {
    // Act
    const wide = declared('.board');
    const phone = declared('.board', PHONE);

    // Assert
    expect(wide.gap).toBe('var(--bf-space-16) var(--bf-space-8)');
    expect(phone['row-gap']).toBe('var(--bf-space-8)');
  });

  it('given a column, when drawn, then it is a card, by its own class and whatever holds it', () => {
    // Act
    const column = declared('.board-column');

    // Assert
    expect(column).toMatchObject({ background: 'var(--app-card)', 'border-radius': 'var(--bf-radius-card)' });
  });

  it("given a project's screen, when drawn, then it takes the panel's width", () => {
    // Act
    const main = declared('.shell-main:has(.board)', null, SHELL);

    // Assert
    expect(main).toEqual({ 'max-width': 'none' });
  });

  it('given the view shown, when its button is pressed, then an edge marks it beside its tone', () => {
    // Act
    const view = declared('.view-switcher > button');
    const pressed = declared(".view-switcher > button[aria-pressed='true']");

    // Assert
    expect(view['border-color']).toBe('transparent');
    expect(pressed).toMatchObject({ background: 'var(--bf-container)', 'border-color': 'var(--bf-accent)' });
  });
});

describe('the actions that repeat above the board and on its columns', () => {
  it.each(['.board-column-actions > .button-quiet', '.board > .view-bar + .button-quiet'])(
    'given a quiet action, when drawn, then it is muted, and a text under the pointer or in focus: %s',
    (button) => {
      // Act
      const drawn = declared(button);
      const hovered = declared(`${button}:hover`);
      const focused = declared(`${button}:focus-visible`);

      // Assert
      expect(drawn.color).toBe('var(--bf-muted)');
      expect(hovered.color).toBe('var(--bf-text)');
      expect(focused.color).toBe('var(--bf-text)');
    },
  );

  it("given an action at the board's end, when it is in focus, then its ring is inside it, where nothing cuts it", () => {
    // Act
    const focused = declared('.board-column-actions > button:focus-visible');

    // Assert
    expect(focused['outline-offset']).toBe('calc(-1 * var(--bf-size-focus-ring))');
  });
});

describe("New column, after the view's actions", () => {
  it("given it under them, when drawn, then it takes back the column's gap, which is smaller on a phone", () => {
    // Arrange
    const button = '.board > .view-bar + .button-small';
    const place = (media: string | null) =>
      PROJECTS.findIndex((rule) => rule.media === media && selectorsOf(rule).includes(button));

    // Act
    const margins = [declared(button)['margin-top'], declared(button, PHONE)['margin-top']];

    // Assert
    expect(declared('.board')['row-gap'] ?? declared('.board').gap).toContain('var(--bf-space-16)');
    expect(declared('.board', PHONE)['row-gap']).toBe('var(--bf-space-8)');
    expect(margins).toEqual(['calc(-1 * var(--bf-space-16))', 'calc(-1 * var(--bf-space-8))']);
    // The two weigh the same: the later one wins.
    expect(place(PHONE)).toBeGreaterThan(place(null));
  });
});

describe('what is pressed on a board, a card and a checklist', () => {
  it("given a line of the checklist, when a finger presses its buttons, then the box's target is under them", () => {
    // Act
    const button = declared('.task-subtasks button');

    // Assert
    expect(button.position).toBe('relative');
  });

  it("given a card's facts, when its action for today is drawn, then it stands after them, at the line's end", () => {
    // Act
    const today = declared('.task-card-today');
    const links = declared('.task-card > .task-card-links');

    // Assert
    expect(today).toMatchObject({ order: '1', 'margin-left': 'auto' });
    expect(links.order).toBe('2');
  });

  it.each(['.board-column-actions > button', '.task-subtasks button'])(
    'given a button of one sign, when drawn, then it is as wide as it is high, for a mouse and for a finger: %s',
    (button) => {
      // Act
      const mouse = declared(button);
      const finger = declared(button, FINGER);

      // Assert
      expect(mouse['min-width']).toBe('var(--bf-size-control-small)');
      expect(finger['min-width']).toBe('var(--bf-size-min-target)');
    },
  );

  it.each(['.task-card-done-box::after', ".task-subtasks input[type='checkbox']::after"])(
    'given a checkbox, when a finger presses it, then the target around the box is a whole one: %s',
    (target) => {
      // Act
      const finger = declared(target, FINGER);

      // Assert
      expect(finger).toMatchObject({
        content: "''",
        position: 'absolute',
        inset: 'calc((var(--bf-space-20) - var(--bf-size-min-target)) / 2)',
      });
    },
  );

  it.each(['.task-card-open', '.task-card-link'])(
    'given a button that reads as a text, when a finger presses it, then it is a whole target: %s',
    (button) => {
      // Act
      const finger = declared(button, FINGER);

      // Assert
      expect(finger['min-height']).toBe('var(--bf-size-min-target)');
    },
  );
});

describe('the lists', () => {
  it.each(['.projects', '.milestones'])(
    "given a list of the projects', when drawn, then it is a list's width: %s",
    (list) => {
      // Act
      const drawn = declared(list);
      const main = PROJECTS.filter(({ selector }) => selector.startsWith('.shell-main:has('));

      // Assert
      expect(drawn['max-width']).toBe('var(--bf-size-list-max)');
      expect(main.map(({ selector, declarations }) => [selector, Object.fromEntries(declarations)])).toEqual([
        ['.shell-main:has(> :is(.projects, .milestones))', { 'max-width': 'none' }],
      ]);
    },
  );
});

describe('the one main action', () => {
  it.each([
    '.board:has(> form, .view-bar form, .board-column form) > .button-primary',
    '.milestones:has(.milestone form) > .button-primary',
    ".task-detail-section button[type='submit']",
  ])('given another form to submit, when drawn, then this button is outlined: %s', (button) => {
    // Act
    const drawn = declared(button);

    // Assert
    expect(drawn).toMatchObject({
      color: 'var(--bf-text)',
      background: 'var(--bf-background)',
      'border-color': 'var(--bf-field-border)',
    });
  });
});

describe('a text of a comment or a milestone', () => {
  it.each(['.note-read.issue-comment-body', '.note-read.milestone-description'])(
    "given a short text, when drawn, then it is as high as its lines, not as a note's page: %s",
    (text) => {
      // Act
      const drawn = declared(text);
      const last = declared(`${text} > :last-child`);

      // Assert
      expect(drawn['min-height']).toBe('0');
      expect(drawn).toHaveProperty('padding');
      expect(last['margin-bottom']).toBe('0');
    },
  );
});

describe('what the rules leave to others', () => {
  it("given a question inside a section, when the section's titles are drawn, then the question's keeps its own look", () => {
    // Act
    const titles = PROJECTS.flatMap(({ selector }) => selectorsOf({ selector })).filter((selector) =>
      /^\.task-detail-section.* h3$/u.test(selector),
    );

    // Assert
    expect(titles).toEqual(['.task-detail-section > h3']);
  });

  it("given Today's milestones, when the projects' rules are read, then none draws them", () => {
    // Act
    const rules = PROJECTS.filter(({ selector }) => selector.includes('.today-milestones'));

    // Assert
    expect(rules).toEqual([]);
  });
});
