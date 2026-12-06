import { MosaicError } from '../errors';
import { entryNameProblem, EntryNameInvalidError, isNameTaken } from './entry-names';

// Drawings (UC-26, FR-DG-04 to FR-DG-06): Excalidraw scenes kept as `.excalidraw` files in the vault folder, in
// Excalidraw's own JSON format, so Excalidraw and Obsidian's plugin open them as they are. A drawing syncs as an item of
// kind `drawing`, its bytes as they are, named by its path; when two devices changed it, both versions are kept, the
// other one as a conflict copy (FR-SY-07, UC-16 AF-01). The core only makes, checks and reads these files: the canvas
// that edits them is the app's (Excalidraw is a React component), and the CLI cannot edit them (FR-CL-02).

/** The item kind of a drawing: a file of the vault folder, merged by keeping both versions. */
export const DRAWING_KIND = 'drawing';

/** A drawing's extension, Excalidraw's. */
export const DRAWING_EXTENSION = '.excalidraw';

/**
 * What a drawing Mosaic writes names as its source: Excalidraw writes the address of the page that saved it, which would
 * differ between the devices of a vault (and name a self-hosted server) for nothing.
 */
export const DRAWING_SOURCE = 'mosaic';

/** A drawing's scene, as its file holds it: Excalidraw reads the elements, the scene's settings and its images. */
export interface DrawingScene {
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

/** UC-26 AF-02: the file is not an Excalidraw drawing, so it is not opened, and nothing is written over it. */
export class DrawingInvalidError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('drawing-invalid', 'Mosaic cannot open this drawing: it is not a valid Excalidraw file.', options);
  }
}

/** Whether a vault path is a drawing's: a file named something with `.excalidraw`. */
export function isDrawingPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.length > DRAWING_EXTENSION.length && name.toLowerCase().endsWith(DRAWING_EXTENSION);
}

/** A name as the User typed it, without the `.excalidraw` they may have added. */
function withoutExtension(name: string): string {
  return name.toLowerCase().endsWith(DRAWING_EXTENSION) ? name.slice(0, -DRAWING_EXTENSION.length) : name;
}

/** A drawing's file name: the name with `.excalidraw`, added once whether or not the User typed it. */
export function drawingFileName(name: string): string {
  return name.toLowerCase().endsWith(DRAWING_EXTENSION) ? name : `${name}${DRAWING_EXTENSION}`;
}

/**
 * The file name of a new drawing named `name` in a folder holding `siblings` (UC-26 step 1, AF-01 as UC-18 AF-01):
 * EntryNameInvalidError says why it cannot be used.
 */
export function checkDrawingName(name: string, siblings: Iterable<string>): string {
  const title = withoutExtension(name);
  const fileName = drawingFileName(name);
  const problem = entryNameProblem(title) ?? entryNameProblem(fileName);
  if (problem !== null) {
    throw new EntryNameInvalidError(problem);
  }
  if (isNameTaken(fileName, siblings)) {
    throw new EntryNameInvalidError('taken');
  }
  return fileName;
}

const encoder = new TextEncoder();

/** A drawing as Excalidraw writes it: JSON indented by two spaces. */
function encodeDrawing(drawing: Record<string, unknown>): Uint8Array {
  return encoder.encode(JSON.stringify(drawing, null, 2));
}

/** The file of a new, empty drawing (FR-DG-04): a scene with nothing in it, on Excalidraw's white canvas. */
export function emptyDrawing(): Uint8Array {
  return encodeDrawing({
    type: 'excalidraw',
    version: 2,
    source: DRAWING_SOURCE,
    elements: [],
    appState: { gridSize: 20, viewBackgroundColor: '#ffffff' },
    files: {},
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The scene of a drawing's file, checked as Excalidraw checks a file it loads: JSON of type `excalidraw`, its elements a
 * list of elements, each with a type, its settings and images objects when there. Anything else is DrawingInvalidError
 * (AF-02): the file is never read as a drawing, so it is never saved over.
 */
export function parseDrawing(bytes: Uint8Array): DrawingScene {
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw new DrawingInvalidError({ cause: error });
  }
  if (!isObject(data) || data.type !== 'excalidraw') {
    throw new DrawingInvalidError();
  }
  const { elements = [], appState = {}, files = {} } = data;
  if (
    !Array.isArray(elements) ||
    !elements.every((element) => isObject(element) && typeof element.type === 'string') ||
    !isObject(appState) ||
    !isObject(files)
  ) {
    throw new DrawingInvalidError();
  }
  return { elements: elements as Record<string, unknown>[], appState, files };
}
