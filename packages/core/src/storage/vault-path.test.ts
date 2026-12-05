import { describe, expect, it } from 'vitest';

import { UnsafePathError } from './errors';
import { assertVaultPath, isVaultPath, parentFolders } from './vault-path';

describe('assertVaultPath', () => {
  it.each(['Daily/2027-01-14.md', 'note.md', 'Projects/App/Design notes.md', '.obsidian/app.json', 'a/b/c/d.png'])(
    'given the safe path %s, when checked, then accepts it',
    (path) => {
      // Act
      const act = () => {
        assertVaultPath(path);
      };

      // Assert
      expect(act).not.toThrow();
    },
  );

  it.each([
    ['an empty path', ''],
    ['an absolute path', '/etc/passwd'],
    ['a parent segment', '../outside.md'],
    ['a nested parent segment', 'notes/../../outside.md'],
    ['a current-folder segment', './note.md'],
    ['an empty segment', 'notes//note.md'],
    ['a trailing slash', 'notes/'],
    ['a backslash', 'notes\\note.md'],
    ['a drive letter', 'C:/Windows/system.ini'],
    ['a colon (an alternate data stream)', 'note.md:hidden'],
    ['a NUL character', 'note\u0000.md'],
    ['a control character', 'note\u001f.md'],
    ['a character Windows forbids', 'what?.md'],
    ['a trailing dot', 'notes./note.md'],
    ['a trailing space', 'note.md '],
    ['a Windows device name', 'CON'],
    ['a Windows device name with an extension', 'notes/nul.txt'],
    ['a numbered Windows device name', 'lpt9.md'],
    ['a superscript-numbered Windows device name', 'COM¹.md'],
  ])('given %s, when checked, then refuses it without naming the path', (_case, path) => {
    // Act
    const act = () => {
      assertVaultPath(path);
    };

    // Assert
    expect(act).toThrow(UnsafePathError);
    expect(act).toThrow('The path is not a safe vault path.');
  });
});

describe('isVaultPath', () => {
  it('given a safe and an unsafe path, when checked, then tells them apart', () => {
    // Act
    const safe = isVaultPath('notes/note.md');
    const unsafe = isVaultPath('../note.md');

    // Assert
    expect(safe).toBe(true);
    expect(unsafe).toBe(false);
  });
});

describe('parentFolders', () => {
  it('given a nested path, when asked, then lists each folder from the top', () => {
    // Act
    const folders = parentFolders('a/b/c.md');

    // Assert
    expect(folders).toEqual(['a', 'a/b']);
  });

  it('given a path at the top, when asked, then lists none', () => {
    // Act
    const folders = parentFolders('c.md');

    // Assert
    expect(folders).toEqual([]);
  });
});
