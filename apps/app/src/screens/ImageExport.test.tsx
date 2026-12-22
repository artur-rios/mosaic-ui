import { AttachmentTooLargeError, type Notes } from '@mosaic/core';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { FileToSave } from '../platform/services';
import {
  createImageExportStore,
  type ImageExportRequest,
  type ImageExportStoreOptions,
} from '../stores/image-export-store';
import { ImageExport } from './ImageExport';

// The export dialog (UC-27 steps 1 to 3): PNG or SVG, then saved where the User says, or into the vault (AF-02).

function request(overrides: Partial<ImageExportRequest> = {}): ImageExportRequest {
  return {
    subject: 'diagram',
    name: 'Plan diagram',
    from: 'Plan.md',
    render: (format) => Promise.resolve(new TextEncoder().encode(format)),
    ...overrides,
  };
}

function shown(options: Partial<ImageExportStoreOptions> = {}, started: ImageExportRequest | null = request()) {
  const store = createImageExportStore({ saveFile: () => Promise.resolve(true), notes: null, ...options });
  if (started !== null) {
    store.getState().start(started);
  }
  const user = userEvent.setup();
  render(<ImageExport store={store} />);
  return { store, user };
}

describe('ImageExport (UC-27)', () => {
  it('given no export started, when shown, then nothing shows', () => {
    // Act
    shown({}, null);

    // Assert
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('given a diagram to export in an installed app, when shown, then it offers PNG, chosen, or SVG, and to save it as a file', () => {
    // Act
    shown();

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'Export the diagram' });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'PNG' }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'SVG' }).checked).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save as…' }).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Save to the vault' })).toBeNull();
  });

  it('given SVG chosen, when saved as a file, then the SVG is saved under its name and it says where', async () => {
    // Arrange
    const saved: FileToSave[] = [];
    const { user } = shown({
      saveFile: (file) => {
        saved.push(file);
        return Promise.resolve(true);
      },
    });

    // Act
    await user.click(screen.getByRole('radio', { name: 'SVG' }));
    await user.click(screen.getByRole('button', { name: 'Save as…' }));

    // Assert
    expect(saved.map((file) => [file.name, file.mediaType])).toEqual([['Plan diagram.svg', 'image/svg+xml']]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Saved “Plan diagram.svg”.');
  });

  it('given the web version, when an image is saved, then it is downloaded and it says so', async () => {
    // Arrange
    const { user } = shown({ web: true });

    // Act
    await user.click(screen.getByRole('button', { name: 'Download' }));

    // Assert
    expect(screen.getByRole('status').textContent).toContain('Downloaded “Plan diagram.png”.');
  });

  it('given a drawing with a vault, when saved into the vault, then it says where it was added (AF-02)', async () => {
    // Arrange
    const addAttachment = vi.fn(() =>
      Promise.resolve({ itemId: 'i', path: 'attachments/Sketch.png', embed: '![[Sketch.png]]' }),
    );
    const notes = { addAttachment } as unknown as Notes;
    const { user } = shown(
      { notes: () => notes },
      request({ subject: 'drawing', name: 'Sketch', from: 'Sketch.excalidraw' }),
    );

    // Act
    expect(screen.getByRole('dialog', { name: 'Export the drawing' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save to the vault' }));

    // Assert
    expect(addAttachment).toHaveBeenCalledWith({
      name: 'Sketch.png',
      content: new TextEncoder().encode('png'),
      note: 'Sketch.excalidraw',
    });
    expect(screen.getByRole('status').textContent).toContain('Saved to the vault as “attachments/Sketch.png”.');
  });

  it('given an image that cannot be made, when saved, then it says so and the dialog stays', async () => {
    // Arrange
    const { user } = shown({}, request({ render: () => Promise.reject(new Error('no canvas')) }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Save as…' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toContain('The image could not be made. Try again.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('given a file that cannot be written, when saved, then it says so', async () => {
    // Arrange
    const { user } = shown({ saveFile: () => Promise.reject(new Error('denied')) });

    // Act
    await user.click(screen.getByRole('button', { name: 'Save as…' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(
      'The image could not be saved there. Choose another place.',
    );
  });

  it('given an image larger than the item limit, when saved into the vault, then it says the limit (AF-02)', async () => {
    // Arrange
    const notes = { addAttachment: () => Promise.reject(new AttachmentTooLargeError(1024)) } as unknown as Notes;
    const { user } = shown({ notes: () => notes });

    // Act
    await user.click(screen.getByRole('button', { name: 'Save to the vault' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(
      '“Plan diagram.png” is larger than the item limit (1.0 KB)',
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('given the export being made, when shown, then its actions wait', () => {
    // Arrange
    const { store } = shown({ notes: () => ({}) as unknown as Notes });

    // Act
    act(() => {
      store.setState({ busy: true });
    });

    // Assert
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save as…' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save to the vault' }).disabled).toBe(true);
    expect(screen.getByText('Exporting…')).toBeTruthy();
  });

  it('given an export open, when cancelled, then the dialog closes and nothing is said', async () => {
    // Arrange
    const saveFile = vi.fn(() => Promise.resolve(true));
    const { user } = shown({ saveFile });

    // Act
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('given an export open, when Escape is pressed, then it closes', async () => {
    // Arrange
    const { user } = shown();

    // Act
    await user.keyboard('{Escape}');

    // Assert
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('ImageExport leaving its screen (UC-27)', () => {
  it('given an image saved, when the screen it was saved from goes, then nothing of it is said on the next screen', async () => {
    // Arrange
    const store = createImageExportStore({ saveFile: () => Promise.resolve(true), notes: null });
    store.getState().start(request());
    await store.getState().saveAs();
    const first = render(<ImageExport store={store} />);
    expect(screen.getByRole('status').textContent).toContain('Saved “Plan diagram.png”.');

    // Act
    first.unmount();
    render(<ImageExport store={store} />);

    // Assert
    expect(screen.queryByRole('status')).toBeNull();
    expect(store.getState().saved).toBeNull();
  });
});
