import { emptyDrawing, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DrawingCanvasProps } from '../drawings/DrawingCanvas';
import type { FileToSave } from '../platform/services';
import { createDrawingStore } from '../stores/drawing-store';
import { createImageExportStore } from '../stores/image-export-store';
import { DrawingScreen } from './DrawingScreen';

// The canvas screen (UC-26 step 2, FR-DG-05): the drawing full screen, saved as it is drawn and on close, and a file
// that is not a drawing refused (AF-02). Excalidraw itself is a stand-in here, which draws a rectangle when asked.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const RECTANGLE = { id: 'r', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 1 };

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault });
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32)]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
});

afterEach(() => {
  close();
});

const drawn = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'mosaic',
  elements: [RECTANGLE],
  appState: {},
  files: {},
});

/** Excalidraw's stand-in: says what it shows, and draws a rectangle when its button is pressed. */
function FakeCanvas({ scene, theme, name, onChange }: DrawingCanvasProps) {
  return (
    <div data-testid="canvas" data-theme={theme} data-name={name} data-elements={String(scene.elements.length)}>
      <button
        type="button"
        onClick={() => {
          onChange(() => drawn);
        }}
      >
        Draw a rectangle
      </button>
    </div>
  );
}

async function shown(path: string | null = 'Sketches/Plan.excalidraw', theme: 'light' | 'dark' = 'light') {
  await engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: emptyDrawing() });
  const drawingStore = createDrawingStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
  const onClose = vi.fn();
  const view = render(
    <DrawingScreen store={drawingStore} path={path} theme={theme} onClose={onClose} canvas={FakeCanvas} />,
  );
  return { drawingStore, onClose, user: userEvent.setup(), view };
}

describe('DrawingScreen (UC-26)', () => {
  it('given a drawing, when opened, then its canvas shows it full screen in the theme, named', async () => {
    // Act
    await shown('Sketches/Plan.excalidraw', 'dark');

    // Assert
    const canvas = await screen.findByTestId('canvas');
    expect(canvas.getAttribute('data-theme')).toBe('dark');
    expect(canvas.getAttribute('data-name')).toBe('Plan');
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Drawing Plan' }).className).toContain('drawing-screen');
    expect(screen.getByRole('status').textContent).toBe('Saved.');
  });

  it('given something drawn, when Close is pressed, then it is saved and the screen closes (FR-DG-05)', async () => {
    // Arrange
    const { user, onClose } = await shown();
    await user.click(await screen.findByRole('button', { name: 'Draw a rectangle' }));
    expect(screen.getByRole('status').textContent).toBe('Not saved yet.');

    // Act
    await user.click(screen.getByRole('button', { name: 'Close the drawing' }));

    // Assert
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce();
    });
    expect(decoder.decode(await vault.read('Sketches/Plan.excalidraw'))).toBe(drawn);
  });

  it('given something drawn, when the page is hidden, then it is saved at once', async () => {
    // Arrange
    const { user } = await shown();
    await user.click(await screen.findByRole('button', { name: 'Draw a rectangle' }));

    // Act
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    // Assert
    await vi.waitFor(async () => {
      expect(decoder.decode(await vault.read('Sketches/Plan.excalidraw'))).toBe(drawn);
    });
  });

  it('given something drawn, when the screen goes (a route left), then it is saved', async () => {
    // Arrange
    const { user, view } = await shown();
    await user.click(await screen.findByRole('button', { name: 'Draw a rectangle' }));

    // Act
    view.unmount();

    // Assert
    await vi.waitFor(async () => {
      expect(decoder.decode(await vault.read('Sketches/Plan.excalidraw'))).toBe(drawn);
    });
  });

  it('given a file that is not a valid drawing, when opened, then it says Mosaic cannot open it, shows no canvas and leaves it as it is (AF-02)', async () => {
    // Arrange
    await vault.write('Broken.excalidraw', encoder.encode('not a drawing'));

    // Act
    const { user, onClose } = await shown('Broken.excalidraw');

    // Assert
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Mosaic cannot open this drawing: it is not a valid Excalidraw file. It is left as it is.',
    );
    expect(screen.queryByTestId('canvas')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close the drawing' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(decoder.decode(await vault.read('Broken.excalidraw'))).toBe('not a drawing');
  });

  it('given a drawing not in the vault, when opened, then it says so', async () => {
    // Act
    await shown('Gone.excalidraw');

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('This drawing is not in the vault.');
  });

  it('given no drawing named, when shown, then it says so', async () => {
    // Act
    await shown(null);

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('This drawing is not in the vault.');
  });

  it('given the vault cannot be read, when opened, then it says the drawing cannot be opened now', async () => {
    // Arrange
    vi.spyOn(notes, 'openDrawing').mockRejectedValueOnce(new Error('disk'));

    // Act
    await shown();

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('The drawing cannot be opened right now.');
  });

  it('given a save that fails, when Close is pressed, then it stays, says why, and offers to close without saving', async () => {
    // Arrange
    const { user, onClose, drawingStore } = await shown();
    vi.spyOn(notes, 'saveDrawing').mockRejectedValue(new Error('disk'));
    await user.click(await screen.findByRole('button', { name: 'Draw a rectangle' }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Close the drawing' }));

    // Assert
    expect((await screen.findByRole('status')).textContent).toBe(
      'Not saved: the vault folder cannot be written. The drawing stays here, and is saved at your next change.',
    );
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Close without saving' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(drawingStore.getState().path).toBeNull();
  });

  it.each([
    [{ kind: 'updated', by: 'Phone' }, 'Phone changed this drawing: it shows their change.'],
    [
      { kind: 'conflict-copy', by: 'Phone', copy: 'Sketches/Plan (conflict copy from Phone, 2026-12-06).excalidraw' },
      'Phone changed this drawing too: yours is kept, and theirs is saved as “Plan (conflict copy from Phone, 2026-12-06)”.',
    ],
  ] as const)(
    'given a change from another device, when it lands, then the screen says what happened',
    async (notice, said) => {
      // Arrange
      const { drawingStore } = await shown();
      await screen.findByTestId('canvas');

      // Act
      act(() => {
        drawingStore.setState({ notice });
      });

      // Assert
      expect(screen.getByText(said)).toBeTruthy();
    },
  );

  it('given a change from another device shown, when the scene is given anew, then the canvas starts over from it', async () => {
    // Arrange
    const { drawingStore } = await shown();
    await screen.findByTestId('canvas');
    const scene = drawingStore.getState().scene;

    // Act
    act(() => {
      drawingStore.setState((state) => ({
        scene: { elements: [RECTANGLE], appState: scene?.appState ?? {}, files: {} },
        sceneSeq: state.sceneSeq + 1,
      }));
    });

    // Assert
    expect(screen.getByTestId('canvas').getAttribute('data-elements')).toBe('1');
  });
});

describe('DrawingScreen deleting the drawing (UC-50)', () => {
  it('given something drawn, when Delete is pressed, then it is saved, goes to the Trash with no confirmation, and the screen closes', async () => {
    // Arrange
    const { user, onClose } = await shown();
    await user.click(await screen.findByRole('button', { name: 'Draw a rectangle' }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Delete the drawing' }));

    // Assert
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce();
    });
    expect(await vault.list()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('given the drawing put in the Trash on another device, when that arrives, then the canvas goes and the screen says who did', async () => {
    // Arrange
    const { drawingStore } = await shown();
    await screen.findByTestId('canvas');

    // Act
    act(() => {
      drawingStore.setState({ status: 'trashed', trashedBy: 'Phone', path: null });
    });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('Phone moved this drawing to the Trash.');
    expect(screen.queryByTestId('canvas')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete the drawing' })).toBeNull();
  });

  it.each([
    ['Laptop', 'This drawing came back: you changed it after it was deleted on Laptop.'],
    [null, 'This drawing came back: you changed it after it was deleted.'],
  ])(
    'given strokes kept as a new drawing after it was deleted permanently on another device (%s), when shown, then the canvas stays and the screen says it came back',
    async (by, text) => {
      // Arrange
      const { drawingStore } = await shown();
      await screen.findByTestId('canvas');

      // Act
      act(() => {
        drawingStore.setState({ notice: { kind: 'kept', by } });
      });

      // Assert
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.getByTestId('canvas')).toBeTruthy();
    },
  );

  it('given strokes that brought the drawing back after another device put it in the Trash, when shown, then the canvas stays and the screen says so', async () => {
    // Arrange
    const { drawingStore } = await shown();
    await screen.findByTestId('canvas');

    // Act
    act(() => {
      drawingStore.setState({ notice: { kind: 'came-back', by: 'Phone' } });
    });

    // Assert
    expect(screen.getByText('Phone moved this drawing to the Trash: what you drew brought it back.')).toBeTruthy();
    expect(screen.getByTestId('canvas')).toBeTruthy();
  });

  it('given the vault locked, when Delete is pressed, then the drawing stays open and the screen says why', async () => {
    // Arrange
    const { user, drawingStore } = await shown();
    await screen.findByTestId('canvas');
    drawingStore.setState({ trash: () => Promise.resolve(false), trashProblem: 'locked' });

    // Act
    await user.click(screen.getByRole('button', { name: 'Delete the drawing' }));

    // Assert
    expect(screen.getByTestId('canvas')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Not moved to the Trash');
  });
});

describe('DrawingScreen exporting the drawing (UC-27, FR-DG-08)', () => {
  async function exporting(theme: 'light' | 'dark' = 'light') {
    await engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: emptyDrawing() });
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    const saved: FileToSave[] = [];
    const exports = createImageExportStore({
      saveFile: (file) => {
        saved.push(file);
        return Promise.resolve(true);
      },
      notes: () => notes,
    });
    const exportImage = vi.fn((scene: { elements: readonly unknown[] }, shownTheme: string, format: string) =>
      Promise.resolve(new TextEncoder().encode(`${format}:${shownTheme}:${String(scene.elements.length)}`)),
    );
    render(
      <DrawingScreen
        store={drawingStore}
        path="Sketches/Plan.excalidraw"
        theme={theme}
        onClose={vi.fn()}
        canvas={FakeCanvas}
        exports={exports}
        exportImage={exportImage}
      />,
    );
    return { user: userEvent.setup(), saved, exportImage };
  }

  it('given something drawn and not saved yet, when exported as PNG, then the image of the drawing as drawn, in the theme, is saved under its name', async () => {
    // Arrange
    const { user, saved } = await exporting('dark');
    await user.click(await screen.findByRole('button', { name: 'Draw a rectangle' }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Export the drawing' }));
    await user.click(screen.getByRole('button', { name: 'Save as…' }));

    // Assert
    expect(saved.map((file) => [file.name, decoder.decode(file.bytes)])).toEqual([['Plan.png', 'png:dark:1']]);
    expect(screen.getByText('Saved “Plan.png”.')).toBeTruthy();
  });

  it('given a drawing, when exported as SVG into the vault, then it is an attachment beside the others (AF-02)', async () => {
    // Arrange
    const { user } = await exporting();
    await screen.findByTestId('canvas');

    // Act
    await user.click(screen.getByRole('button', { name: 'Export the drawing' }));
    await user.click(screen.getByRole('radio', { name: 'SVG' }));
    await user.click(screen.getByRole('button', { name: 'Save to the vault' }));

    // Assert
    expect(await screen.findByText('Saved to the vault as “attachments/Plan.svg”.')).toBeTruthy();
    expect(decoder.decode(await vault.read('attachments/Plan.svg'))).toBe('svg:light:0');
  });

  it('given a file that is not a valid drawing, when shown, then no export is offered', async () => {
    // Arrange
    await vault.write('Sketches/Plan.excalidraw', encoder.encode('not a drawing'));

    // Act
    render(
      <DrawingScreen
        store={createDrawingStore({ notes: () => notes, sync: null })}
        path="Sketches/Plan.excalidraw"
        theme="light"
        onClose={vi.fn()}
        canvas={FakeCanvas}
        exports={createImageExportStore({ saveFile: null, notes: () => notes })}
      />,
    );

    // Assert
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Export the drawing' })).toBeNull();
  });
});

describe('DrawingScreen with a conflict copy (UC-16 AF-01)', () => {
  const COPY = 'Sketches/Plan (conflict copy from Phone, 2026-12-05).excalidraw';

  it('given a drawing with a conflict copy, when it opens, then the copy is said, and Open the copy and Delete the copy act on it', async () => {
    // Arrange
    await engine.save({ kind: 'drawing', name: COPY, body: emptyDrawing() });
    const { drawingStore, user, view } = await shown();
    const onOpenDrawing = vi.fn();
    view.rerender(
      <DrawingScreen
        store={drawingStore}
        path="Sketches/Plan.excalidraw"
        theme="light"
        onClose={vi.fn()}
        onOpenDrawing={onOpenDrawing}
        canvas={FakeCanvas}
      />,
    );
    const copies = await screen.findByRole('region', { name: 'Conflict copies' });

    // Assert: the copy's Delete is one of a row, and the drawing's own is on the screen's bar.
    expect([...screen.getByRole('button', { name: 'Delete the copy' }).classList]).toEqual(['button-quiet']);
    expect([...screen.getByRole('button', { name: 'Delete the drawing' }).classList]).toEqual(['button-danger']);
    // Outlined there (base.css), as it asks nothing.
    expect(screen.getByRole('button', { name: 'Delete the drawing' }).matches('.drawing-actions > *')).toBe(true);

    // Act
    await user.click(screen.getByRole('button', { name: 'Open the copy' }));
    await user.click(screen.getByRole('button', { name: 'Delete the copy' }));

    // Assert
    expect(copies.textContent).toContain('Conflict copy from Phone, 2026-12-05');
    expect(onOpenDrawing).toHaveBeenCalledWith(COPY);
    await act(async () => {
      await drawingStore.getState().flush();
    });
    expect(screen.queryByRole('region', { name: 'Conflict copies' })).toBeNull();
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Sketches/Plan.excalidraw']);
  });
});
