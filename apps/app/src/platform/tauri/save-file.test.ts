import { describe, expect, it, vi } from 'vitest';

import { saveFileWithDialog, type SaveDialog, type SaveFileApi } from './save-file';

const PNG = { name: 'Plan.png', bytes: new Uint8Array([137, 80, 78, 71]), mediaType: 'image/png' };

describe('saveFileWithDialog (UC-27 steps 2 and 3, the installed apps)', () => {
  it('given a place chosen in the dialog, when saved, then the bytes are written there and it says so', async () => {
    // Arrange
    const save = vi.fn<SaveDialog>(() => Promise.resolve('/home/ada/Pictures/Plan.png'));
    const write = vi.fn<SaveFileApi['write']>(() => Promise.resolve());

    // Act
    const saved = await saveFileWithDialog({ save, write }, PNG);

    // Assert
    expect(saved).toBe(true);
    expect(save).toHaveBeenCalledWith({
      title: 'Save the image',
      defaultPath: 'Plan.png',
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    expect(write).toHaveBeenCalledWith('/home/ada/Pictures/Plan.png', PNG.bytes);
  });

  it('given an SVG, when saved, then the dialog offers SVG files', async () => {
    // Arrange
    const save = vi.fn<SaveDialog>(() => Promise.resolve('content://documents/Plan.svg'));
    const write = vi.fn<SaveFileApi['write']>(() => Promise.resolve());

    // Act
    await saveFileWithDialog(
      { save, write },
      { name: 'Plan.svg', bytes: new Uint8Array([60]), mediaType: 'image/svg+xml' },
    );

    // Assert
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ filters: [{ name: 'SVG image', extensions: ['svg'] }] }),
    );
    expect(write).toHaveBeenCalledWith('content://documents/Plan.svg', new Uint8Array([60]));
  });

  it('given the dialog cancelled, when saved, then nothing is written and it says so', async () => {
    // Arrange
    const write = vi.fn<SaveFileApi['write']>(() => Promise.resolve());

    // Act
    const saved = await saveFileWithDialog({ save: () => Promise.resolve(null), write }, PNG);

    // Assert
    expect(saved).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('given a write that fails, when saved, then it fails', async () => {
    // Act
    const act = saveFileWithDialog(
      { save: () => Promise.resolve('/read-only/Plan.png'), write: () => Promise.reject(new Error('denied')) },
      PNG,
    );

    // Assert
    await expect(act).rejects.toThrow('denied');
  });
});
