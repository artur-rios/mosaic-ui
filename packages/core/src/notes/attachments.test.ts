import { describe, expect, it } from 'vitest';

import {
  attachmentName,
  embedKindOf,
  embedText,
  isProgramFile,
  mediaTypeOf,
  pastedImageName,
  AttachmentTooLargeError,
} from './attachments';
import { MAX_NAME_BYTES } from './entry-names';
import { LinkTargets } from './links';

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe('attachmentName', () => {
  it('given a valid name not used in the folder, when named, then it is kept as it is (UC-23 step 2)', () => {
    // Act
    const name = attachmentName('Holiday photo.png', ['Notes.md']);

    // Assert
    expect(name).toBe('Holiday photo.png');
  });

  it('given a name used in the folder in another case, when named, then it is numbered before its extension until free', () => {
    // Act
    const name = attachmentName('photo.PNG', ['Photo.png', 'photo 1.png']);

    // Assert
    expect(name).toBe('photo 2.PNG');
  });

  it('given a name without an extension used in the folder, when named, then the number goes at its end', () => {
    // Act
    const name = attachmentName('README', ['readme']);

    // Assert
    expect(name).toBe('README 1');
  });

  it.each([
    ['a:b*c?.png', 'a-b-c-.png'],
    ['quote "this" <now>.pdf', 'quote -this- -now-.pdf'],
    ['pipe|back\\slash.txt', 'pipe-back-slash.txt'],
    ['tab\there.txt', 'tab-here.txt'],
  ])('given %s, with characters FR-NO-17 forbids, when named, then each becomes a hyphen', (given, expected) => {
    // Act
    const name = attachmentName(given, []);

    // Assert
    expect(name).toBe(expected);
  });

  it.each([['Chapter #1 [draft] ^v2.pdf', 'Chapter -1 -draft- -v2.pdf']])(
    "given %s, with characters an embed's link cannot hold, when named, then each becomes a hyphen so ![[name]] finds it",
    (given, expected) => {
      // Act
      const name = attachmentName(given, []);

      // Assert
      expect(name).toBe(expected);
    },
  );

  it.each([
    ['report. ', 'report'],
    ['notes.txt.', 'notes.txt'],
    ['.env', 'env'],
    ['..hidden file.png', 'hidden file.png'],
  ])(
    'given %s, ending with a space or period or starting with a period, when named, then those are dropped',
    (given, expected) => {
      // Act
      const name = attachmentName(given, []);

      // Assert
      expect(name).toBe(expected);
    },
  );

  it.each(['', '...', ' . '])(
    'given the name "%s", which leaves nothing, when named, then it is "Attachment"',
    (given) => {
      // Act
      const name = attachmentName(given, []);

      // Assert
      expect(name).toBe('Attachment');
    },
  );

  it('given a name Windows reserves, when named, then it is numbered as if taken', () => {
    // Act
    const name = attachmentName('CON.txt', []);

    // Assert
    expect(name).toBe('CON 1.txt');
  });

  it('given a name too long for the vault, when named, then it is shortened before its extension to fit 255 bytes', () => {
    // Arrange
    const long = `${'é'.repeat(200)}.pdf`;

    // Act
    const name = attachmentName(long, []);

    // Assert
    expect(bytes(name)).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(name.endsWith('.pdf')).toBe(true);
    expect(name.startsWith('éé')).toBe(true);
  });

  it('given a long name taken in its folder, when named, then its numbered form still fits 255 bytes', () => {
    // Arrange
    const long = `${'a'.repeat(251)}.pdf`;

    // Act
    const name = attachmentName(long, [long]);

    // Assert
    expect(bytes(name)).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(name.endsWith(' 1.pdf')).toBe(true);
  });
});

describe('pastedImageName', () => {
  it.each([
    ['image/png', 'png'],
    ['image/jpeg', 'jpg'],
    ['image/gif', 'gif'],
    ['image/webp', 'webp'],
    ['image/svg+xml', 'svg'],
    ['image/bmp', 'bmp'],
    ['image/x-unknown', 'png'],
  ])(
    "given an image of type %s pasted, when named, then it is Obsidian's “Pasted image” and the local time, with .%s",
    (type, extension) => {
      // Arrange
      const at = new Date(2026, 11, 5, 9, 4, 7);

      // Act
      const name = pastedImageName(at, type);

      // Assert
      expect(name).toBe(`Pasted image 20261205090407.${extension}`);
    },
  );
});

describe('embedKindOf', () => {
  it.each([
    ['photo.png', 'image'],
    ['a/b/Photo.JPG', 'image'],
    ['x.jpeg', 'image'],
    ['x.gif', 'image'],
    ['x.webp', 'image'],
    ['diagram.svg', 'image'],
    ['x.bmp', 'image'],
    ['paper.PDF', 'pdf'],
    ['Sketches/Plan.excalidraw', 'drawing'],
    ['Plan.Excalidraw', 'drawing'],
    ['Idea.md', 'note'],
    ['archive.zip', 'other'],
    ['README', 'other'],
  ])('given %s, when its embed is shown, then it is a %s', (path, kind) => {
    // Act
    const shown = embedKindOf(path);

    // Assert
    expect(shown).toBe(kind);
  });
});

describe('mediaTypeOf', () => {
  it.each([
    ['photo.png', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
    ['photo.jpeg', 'image/jpeg'],
    ['photo.gif', 'image/gif'],
    ['photo.webp', 'image/webp'],
    ['diagram.svg', 'image/svg+xml'],
    ['photo.bmp', 'image/bmp'],
    ['paper.pdf', 'application/pdf'],
    ['archive.zip', 'application/octet-stream'],
  ])('given %s, when its media type is asked, then it is %s', (path, type) => {
    // Act
    const mediaType = mediaTypeOf(path);

    // Assert
    expect(mediaType).toBe(type);
  });
});

describe('embedText', () => {
  it('given an attachment whose name alone finds it, when embedded, then the embed is ![[name]] (UC-23 step 3)', () => {
    // Arrange
    const targets = new LinkTargets(['Idea.md', 'attachments/photo.png']);

    // Act
    const embed = embedText('attachments/photo.png', 'Idea.md', targets);

    // Assert
    expect(embed).toBe('![[photo.png]]');
  });

  it('given another file of that name nearer the note, when embedded, then the embed is its full path', () => {
    // Arrange
    const targets = new LinkTargets(['Work/Idea.md', 'Work/photo.png', 'attachments/photo.png']);

    // Act
    const embed = embedText('attachments/photo.png', 'Work/Idea.md', targets);

    // Assert
    expect(embed).toBe('![[attachments/photo.png]]');
  });
});

describe('AttachmentTooLargeError', () => {
  it('given a limit, when made, then it says the limit in people’s units and never names the file (AF-01)', () => {
    // Act
    const error = new AttachmentTooLargeError(50 * 1024 * 1024);

    // Assert
    expect(error.code).toBe('attachment-too-large');
    expect(error.limitBytes).toBe(52_428_800);
    expect(error.message).toBe('The file is larger than the item limit (50 MB): it was not added.');
  });
});

describe('isProgramFile', () => {
  it.each([
    'setup.exe',
    'Tools/install.MSI',
    'run.bat',
    'run.cmd',
    'script.ps1',
    'macro.vbs',
    'app.js',
    'link.lnk',
    'page.hta',
    'tool.jar',
    'App.AppImage',
    'launcher.desktop',
    'build.sh',
    'app.apk',
    'tool.py',
  ])('given %s, a file the system would run, when checked, then it is a program', (path) => {
    // Act
    const program = isProgramFile(path);

    // Assert
    expect(program).toBe(true);
  });

  it.each(['data.zip', 'paper.pdf', 'photo.png', 'notes.txt', 'Readme', 'sheet.xlsx', 'exe', 'archive.exe.zip'])(
    'given %s, a document, when checked, then it is not a program',
    (path) => {
      // Act
      const program = isProgramFile(path);

      // Assert
      expect(program).toBe(false);
    },
  );
});
