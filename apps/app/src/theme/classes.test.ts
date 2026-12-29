// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseCss } from './testing/css';
import { appStylesheets } from './testing/tokens';

// A class with no rule is a part of a screen nobody drew, or a name misspelled: every class the app's components name
// has one, or is listed here with why it has none. Only names written out (`className="…"`) are read, not computed ones.

/** The classes with no rule in any stylesheet, and why. */
const UNSTYLED: Record<string, string> = {
  board: 'not styled yet',
  'board-placed': 'not styled yet',
  'calendar-agenda-empty': 'not styled yet',
  'calendar-columns': 'not styled yet',
  'calendar-entry-mark': 'not styled yet',
  'calendar-moved': 'not styled yet',
  'calendar-new-event': 'not styled yet',
  'calendar-subscriptions-open': 'not styled yet',
  'close-account-explanation': 'not styled yet',
  'devices-current': 'not styled yet',
  'devices-item': 'not styled yet',
  'devices-list': 'not styled yet',
  'devices-projects-changed': 'not styled yet',
  'devices-removed': 'not styled yet',
  'drawing-conflicts': 'not styled yet',
  'drawing-notice': 'not styled yet',
  drawings: 'not styled yet',
  'event-form': 'not styled yet',
  'event-repeat-now': 'not styled yet',
  'first-open': 'not styled yet',
  'focus-notice': 'not styled yet',
  'focus-offer': 'not styled yet',
  'focus-session': 'not styled yet',
  'focus-start': 'not styled yet',
  'forgot-password': 'not styled yet',
  'google-callback': 'not styled yet',
  'google-sign-in': 'not styled yet',
  home: 'not styled yet',
  'image-export-saved': 'not styled yet',
  invitation: 'not styled yet',
  'issue-comment': 'not styled yet',
  'issue-comment-edited': 'not styled yet',
  'issue-comment-question': 'not styled yet',
  milestone: 'not styled yet',
  milestones: 'not styled yet',
  'moved-vault': 'not styled yet',
  'note-editor': 'not styled yet',
  notes: 'not styled yet',
  'notes-copy': 'not styled yet',
  'notes-drawing-name': 'not styled yet',
  'notes-editor': 'not styled yet',
  'notes-folder': 'not styled yet',
  'notes-pane': 'not styled yet',
  'notes-search': 'not styled yet',
  'pairing-code': 'not styled yet',
  'pairing-qr': 'not styled yet',
  projects: 'not styled yet',
  'projects-came-back': 'not styled yet',
  radio: 'not styled yet',
  'recovery-key': 'not styled yet',
  'reset-password': 'not styled yet',
  'shell-account': 'not styled yet',
  'shell-notice': 'not styled yet',
  'shell-projects': 'not styled yet',
  'shell-settings': 'not styled yet',
  'shell-trash': 'not styled yet',
  'sign-in': 'not styled yet',
  'subscribe-choices': 'not styled yet',
  'subscribed-event-read-only': 'not styled yet',
  'subscription-ended': 'not styled yet',
  'sync-status': 'not styled yet',
  'sync-status-failure': 'not styled yet',
  'sync-status-headline': 'not styled yet',
  'sync-status-rejected': 'not styled yet',
  'task-detail-number': 'not styled yet',
  'task-detail-place': 'not styled yet',
  'task-form-notice': 'not styled yet',
  'today-new-work-item': 'not styled yet',
  'today-note': 'not styled yet',
  trash: 'not styled yet',
  'update-notice': 'not styled yet',
  'vault-folder-alert': 'not styled yet',
  'vault-unreadable': 'not styled yet',
  'vault-warning': 'not styled yet',
  'view-cards': 'not styled yet',
  'view-columns': 'not styled yet',
  'view-table-done': 'not styled yet',
};

/** The app's sources, `apps/app/src`. */
const SRC = join(import.meta.dirname, '..');

/** The classes a component's source names, each once. */
function classesIn(source: string): string[] {
  return [
    ...new Set([...source.matchAll(/\bclassName="([^"]*)"/gu)].flatMap(([, names]) => (names ?? '').split(/\s+/u))),
  ].filter((name) => name !== '');
}

/** The selector without its `:has(…)` and `:not(…)`, whatever they hold: they say where a rule holds, not what it draws. */
function withoutConditions(selector: string): string {
  const start = /:(?:has|not)\(/iu.exec(selector);
  if (start === null) {
    return selector;
  }
  let end = start.index + start[0].length;
  for (let depth = 1; depth > 0 && end < selector.length; end += 1) {
    depth += selector[end] === '(' ? 1 : selector[end] === ')' ? -1 : 0;
  }
  return withoutConditions(selector.slice(0, start.index) + selector.slice(end));
}

/** The classes a stylesheet's selectors draw. */
function classesStyled(css: string): string[] {
  return parseCss(css).flatMap(({ selector }) =>
    // An attribute's value may hold a dot or a parenthesis.
    [...withoutConditions(selector.replaceAll(/\[[^\]]*\]/gu, '')).matchAll(/\.([a-z_][\w-]*)/giu)].map(
      ([, name]) => name ?? '',
    ),
  );
}

/** The classes with a rule in one of the app's stylesheets. */
function classesWithRule(): Set<string> {
  return new Set(appStylesheets().flatMap(({ css }) => classesStyled(css)));
}

/** The classes the app's components name, each with the files that name it. */
function classesNamed(): Map<string, string[]> {
  const named = new Map<string, string[]>();
  for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' }).sort()) {
    if (file.endsWith('.tsx') && !file.endsWith('.test.tsx')) {
      for (const name of classesIn(readFileSync(join(SRC, file), 'utf8'))) {
        named.set(name, [...(named.get(name) ?? []), file]);
      }
    }
  }
  return named;
}

/** The names of the list that need no excuse: no component names them any more, or they have a rule. */
function staleExcuses(
  excused: readonly string[],
  named: { has: (name: string) => boolean },
  styled: ReadonlySet<string>,
): string[] {
  return excused.filter((name) => !named.has(name) || styled.has(name));
}

describe("the app's classes", () => {
  it('given the components, when their classes are read, then each has a rule or a reason to have none', () => {
    // Arrange
    const styled = classesWithRule();

    // Act
    const unstyled = [...classesNamed()]
      .filter(([name]) => !styled.has(name) && !Object.hasOwn(UNSTYLED, name))
      .map(([name, files]) => `${name} (${files.join(', ')})`);

    // Assert
    expect(unstyled.sort()).toEqual([]);
  });

  it('given a component and a stylesheet, when their classes are read, then each name is found once and whole', () => {
    // Arrange
    const component = '<p className="a b-c"><i className="a  d" /><b className={`e`} /></p>';
    // `d`, `e`, `g` and `h` only say where a rule holds: a class named in `:not()` or `:has()` alone is not styled.
    const stylesheet =
      "/* .no */ .a > .b-c:not(.d), p[data-x='.no']:has(> :is(.e, .g:not(.h))) .i { gap: 0; } @media print { .f { gap: 0; } }";

    // Act
    const named = classesIn(component);
    const styled = classesStyled(stylesheet);

    // Assert
    expect(named).toEqual(['a', 'b-c', 'd']);
    expect(styled).toEqual(['a', 'b-c', 'i', 'f']);
  });

  it('given the classes with no rule, when read, then each is still named by a component and still has none', () => {
    // Act
    const stale = staleExcuses(Object.keys(UNSTYLED), classesNamed(), classesWithRule());

    // Assert
    expect(stale).toEqual([]);
  });

  it('given a class that gained a rule and one no component names, when the list is read, then both are stale', () => {
    // Act
    const stale = staleExcuses(['a', 'b', 'c'], new Set(['a', 'b']), new Set(['b']));

    // Assert
    expect(stale).toEqual(['b', 'c']);
  });
});
