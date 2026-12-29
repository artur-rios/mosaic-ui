// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseCss } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of the projects, their boards, the tasks and the milestones depends on: jsdom applies no stylesheet, so
// these read the rules as written.

function rulesOf(name: string) {
  return parseCss(appStylesheets().find(({ file }) => file === name)?.css ?? '');
}

const PROJECTS = rulesOf('src/theme/projects.css');
const SHELL = rulesOf('src/theme/shell.css');

/** The selectors of a rule's list, each on one line; a comma in parentheses parts nothing. */
function selectorsOf(selector: string): string[] {
  return selector
    .replaceAll(/\s+/gu, ' ')
    .split(/, (?![^(]*\))/u)
    .map((each) => each.trim());
}

/** What the rules that name exactly `selector` in their list declare inside `media`, a later one over an earlier. */
function declared(selector: string, media: string | null = null, rules = PROJECTS): Record<string, string> {
  return Object.fromEntries(
    rules
      .filter((rule) => rule.media === media && selectorsOf(rule.selector).includes(selector))
      .flatMap(({ declarations }) => declarations),
  );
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

describe('what is pressed on a board, a card and a checklist', () => {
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
    const titles = PROJECTS.flatMap(({ selector }) => selectorsOf(selector)).filter((selector) =>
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
