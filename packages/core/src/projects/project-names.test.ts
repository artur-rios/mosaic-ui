import { describe, expect, it } from 'vitest';

import {
  checkProjectKey,
  checkProjectName,
  MAX_PROJECT_KEY_LENGTH,
  numberedProjectKey,
  numberedProjectName,
  ProjectKeyInvalidError,
  ProjectKeyRequiredError,
  ProjectKeyTooLongError,
  ProjectNameRequiredError,
  sameProjectName,
  suggestProjectKey,
} from './project-names';

describe('project names and keys (UC-28 steps 2-3, FR-PJ-01, FR-PJ-11)', () => {
  it.each([
    ['Mosaic app', 'mosaic-app'],
    ['  Mosaic   App  ', 'mosaic-app'],
    ['Café & Crème', 'cafe-creme'],
    ['Q4 2026 roadmap', 'q4-2026-roadmap'],
    ['--Hello--World--', 'hello-world'],
    ['Ångström Ø', 'angstrom'],
    ['A very long project name that goes on', 'a-very-long-project'],
    ['abcdefghijklmnopqrst-uvw', 'abcdefghijklmnopqrst'],
    ['日本語', ''],
  ])('given the name %j, when a key is suggested, then it is %j', (name, key) => {
    expect(suggestProjectKey(name, [])).toBe(key);
  });

  it('given every suggestion, when checked, then it is a valid key or empty', () => {
    for (const name of ['Mosaic app', 'A very long project name that goes on', 'x'.repeat(40), 'É-É-É']) {
      const key = suggestProjectKey(name, []);
      expect(() => {
        checkProjectKey(key);
      }).not.toThrow();
    }
  });

  it('given the suggested key taken, when suggested, then the next free numbered key is, within 20 characters', () => {
    expect(suggestProjectKey('Mosaic app', ['mosaic-app'])).toBe('mosaic-app-2');
    expect(suggestProjectKey('Mosaic app', ['mosaic-app', 'mosaic-app-2'])).toBe('mosaic-app-3');
    expect(suggestProjectKey('abcdefghijklmnopqrst', ['abcdefghijklmnopqrst'])).toBe('abcdefghijklmnopqr-2');
  });

  it('given a key and a number, when numbered, then it ends with the number and stays within 20 characters', () => {
    expect(numberedProjectKey('app', 2)).toBe('app-2');
    expect(numberedProjectKey('abcdefghij-klmnopqrs', 12)).toBe('abcdefghij-klmnop-12');
    expect(numberedProjectKey('abcdefghij-klmnopq-r', 2)).toBe('abcdefghij-klmnopq-2');
    expect(numberedProjectKey('abcdefghij-klmnopq-r', 2).length).toBeLessThanOrEqual(MAX_PROJECT_KEY_LENGTH);
  });

  it('given a name and a number, when numbered, then the number follows the name', () => {
    expect(numberedProjectName('Work', 2)).toBe('Work 2');
  });

  it.each(['app', 'a', 'mosaic-app-2', '2026', 'a-', 'abcdefghijklmnopqrst'])(
    'given the key %j, when checked, then it is valid',
    (key) => {
      expect(() => {
        checkProjectKey(key);
      }).not.toThrow();
    },
  );

  it.each([
    ['', ProjectKeyRequiredError, 'project-key-required'],
    ['abcdefghijklmnopqrstu', ProjectKeyTooLongError, 'project-key-too-long'],
    ['App', ProjectKeyInvalidError, 'project-key-invalid'],
    ['my app', ProjectKeyInvalidError, 'project-key-invalid'],
    ['café', ProjectKeyInvalidError, 'project-key-invalid'],
    ['app_2', ProjectKeyInvalidError, 'project-key-invalid'],
    [' app', ProjectKeyInvalidError, 'project-key-invalid'],
  ])('given the key %j, when checked, then it is refused saying why (AF-03)', (key, error, code) => {
    expect(() => {
      checkProjectKey(key);
    }).toThrow(error);
    try {
      checkProjectKey(key);
    } catch (thrown) {
      expect((thrown as ProjectKeyInvalidError).code).toBe(code);
    }
  });

  it.each(['', '   ', '\t\n'])('given the name %j, when checked, then it is asked for (AF-01)', (name) => {
    expect(() => checkProjectName(name)).toThrow(ProjectNameRequiredError);
  });

  it('given a name with spaces around it, when checked, then it is the name without them, composed', () => {
    expect(checkProjectName('  Café plans ')).toBe('Café plans');
  });

  it('given two names that differ only in case or composition, when compared, then they are the same (AF-02)', () => {
    expect(sameProjectName('Work', 'WORK')).toBe(true);
    expect(sameProjectName('Café', 'Café')).toBe(true);
    expect(sameProjectName('Work', 'Works')).toBe(false);
  });
});
