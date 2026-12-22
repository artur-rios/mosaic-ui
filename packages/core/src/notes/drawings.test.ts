import { describe, expect, it } from 'vitest';

import {
  checkDrawingName,
  DRAWING_KIND,
  DRAWING_SOURCE,
  DrawingInvalidError,
  drawingFileName,
  emptyDrawing,
  isDrawingPath,
  parseDrawing,
} from './drawings';
import { EntryNameInvalidError } from './entry-names';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytes(value: unknown): Uint8Array {
  return encoder.encode(typeof value === 'string' ? value : JSON.stringify(value));
}

describe('isDrawingPath', () => {
  it.each(['Sketch.excalidraw', 'Work/Plan.EXCALIDRAW', 'a.b.excalidraw'])(
    'given the path %s, when checked, then it is a drawing',
    (path) => {
      // Act
      const drawing = isDrawingPath(path);

      // Assert
      expect(drawing).toBe(true);
    },
  );

  it.each(['Sketch.md', 'Sketch.excalidraw.md', 'Sketch.excalidraw.png', 'excalidraw', 'Work/.excalidraw', 'a.excali'])(
    'given the path %s, when checked, then it is not a drawing',
    (path) => {
      // Act
      const drawing = isDrawingPath(path);

      // Assert
      expect(drawing).toBe(false);
    },
  );

  it('given the kind, when read, then it is drawing', () => {
    // Assert
    expect(DRAWING_KIND).toBe('drawing');
  });
});

describe('drawingFileName', () => {
  it.each([
    ['Sketch', 'Sketch.excalidraw'],
    ['Sketch.excalidraw', 'Sketch.excalidraw'],
    ['Sketch.Excalidraw', 'Sketch.Excalidraw'],
    ['Plan.v2', 'Plan.v2.excalidraw'],
  ])('given the name %s, when made a file name, then it is %s', (name, fileName) => {
    // Act
    const made = drawingFileName(name);

    // Assert
    expect(made).toBe(fileName);
  });
});

describe('checkDrawingName', () => {
  it('given a valid unused name, when checked, then answers its file name with .excalidraw (FR-DG-04)', () => {
    // Act
    const fileName = checkDrawingName('Sketch', ['Sketch.md', 'Other.excalidraw']);

    // Assert
    expect(fileName).toBe('Sketch.excalidraw');
  });

  it.each([
    ['', 'empty'],
    ['.excalidraw', 'empty'],
    ['Plan: B', 'forbidden-character'],
    ['CON', 'reserved'],
    ['Plan.', 'trailing-space-or-period'],
    ['Plan ', 'trailing-space-or-period'],
    ['a'.repeat(250), 'too-long'],
  ])('given the name %j, when checked, then refuses it as %s (AF-01)', (name, problem) => {
    // Act
    const check = () => checkDrawingName(name, []);

    // Assert
    expect(check).toThrow(EntryNameInvalidError);
    expect(check).toThrow(expect.objectContaining({ problem }) as Error);
  });

  it('given a drawing of that name in another case in the folder, when checked, then refuses it as taken (AF-01)', () => {
    // Act
    const check = () => checkDrawingName('sketch', ['SKETCH.excalidraw']);

    // Assert
    expect(check).toThrow(expect.objectContaining({ problem: 'taken' }) as Error);
  });

  it('given a folder of that file name, when checked, then refuses it as taken (AF-01)', () => {
    // Act
    const check = () => checkDrawingName('Sketch', ['Sketch.excalidraw']);

    // Assert
    expect(check).toThrow(expect.objectContaining({ problem: 'taken' }) as Error);
  });
});

describe('emptyDrawing', () => {
  it('given nothing, when an empty drawing is made, then it is Excalidraw JSON of a scene with nothing in it (FR-DG-04)', () => {
    // Act
    const file = emptyDrawing();

    // Assert
    expect(JSON.parse(decoder.decode(file))).toEqual({
      type: 'excalidraw',
      version: 2,
      source: DRAWING_SOURCE,
      elements: [],
      appState: { gridSize: 20, viewBackgroundColor: '#ffffff' },
      files: {},
    });
    expect(decoder.decode(file)).toContain('\n  "type": "excalidraw",');
  });

  it('given an empty drawing, when parsed, then it is a valid drawing with no elements', () => {
    // Act
    const drawing = parseDrawing(emptyDrawing());

    // Assert
    expect(drawing).toEqual({
      elements: [],
      appState: { gridSize: 20, viewBackgroundColor: '#ffffff' },
      files: {},
    });
  });
});

describe('parseDrawing', () => {
  it('given a drawing with an element and a file, when parsed, then answers its scene as written', () => {
    // Arrange
    const element = { id: 'a', type: 'rectangle', x: 1, y: 2, width: 3, height: 4, version: 2 };
    const files = { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } };

    // Act
    const drawing = parseDrawing(
      bytes({
        type: 'excalidraw',
        version: 2,
        source: 'https://excalidraw.com',
        elements: [element],
        appState: {},
        files,
      }),
    );

    // Assert
    expect(drawing).toEqual({ elements: [element], appState: {}, files });
  });

  it('given a drawing without appState or files, when parsed, then they are empty, as Excalidraw reads them', () => {
    // Act
    const drawing = parseDrawing(bytes({ type: 'excalidraw', elements: [] }));

    // Assert
    expect(drawing).toEqual({ elements: [], appState: {}, files: {} });
  });

  it('given a drawing starting with a byte order mark, when parsed, then it is read', () => {
    // Act
    const drawing = parseDrawing(
      bytes(String.fromCharCode(0xfeff) + JSON.stringify({ type: 'excalidraw', elements: [] })),
    );

    // Assert
    expect(drawing.elements).toEqual([]);
  });

  it.each([
    ['text that is no JSON', 'not json'],
    ['JSON that is not an object', '[1, 2]'],
    ['null', 'null'],
    ['another type', JSON.stringify({ type: 'excalidrawlib', libraryItems: [] })],
    ['no type', JSON.stringify({ elements: [] })],
    ['elements that are not a list', JSON.stringify({ type: 'excalidraw', elements: {} })],
    ['an element that is not an object', JSON.stringify({ type: 'excalidraw', elements: [1] })],
    ['an element without a type', JSON.stringify({ type: 'excalidraw', elements: [{ id: 'a' }] })],
    ['appState that is not an object', JSON.stringify({ type: 'excalidraw', elements: [], appState: [] })],
    ['files that are not an object', JSON.stringify({ type: 'excalidraw', elements: [], files: 'x' })],
    ['an empty file', ''],
  ])('given %s, when parsed, then it is not a valid drawing (AF-02)', (_case, text) => {
    // Act
    const parse = () => parseDrawing(bytes(text));

    // Assert
    expect(parse).toThrow(DrawingInvalidError);
  });

  it('given bytes that are not UTF-8, when parsed, then it is not a valid drawing (AF-02)', () => {
    // Act
    const parse = () => parseDrawing(new Uint8Array([0xff, 0xfe, 0x00, 0x7b]));

    // Assert
    expect(parse).toThrow(DrawingInvalidError);
  });

  it('given an invalid drawing, when refused, then the message says Mosaic cannot open it, naming nothing of it', () => {
    // Act
    let error: unknown;
    try {
      parseDrawing(bytes('{"secret": "plan"}'));
    } catch (caught) {
      error = caught;
    }

    // Assert
    expect(error).toBeInstanceOf(DrawingInvalidError);
    expect((error as DrawingInvalidError).code).toBe('drawing-invalid');
    expect((error as DrawingInvalidError).message).toBe(
      'Mosaic cannot open this drawing: it is not a valid Excalidraw file.',
    );
  });
});
