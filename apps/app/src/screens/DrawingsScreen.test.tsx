import type { VaultDrawing } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { DrawingsProblem, DrawingsState } from '../stores/drawings-store';
import { DrawingsScreen } from './DrawingsScreen';

// The vault's drawings (UC-38, FR-TD-08: the dashboard links here), each opening in the canvas.

function show(drawings: VaultDrawing[] | null, loadProblem: DrawingsProblem | null = null, available = true) {
  const load = vi.fn(() => Promise.resolve());
  const onOpen = vi.fn<(path: string) => void>();
  const store = createStore<DrawingsState>()(() => ({ available, drawings, loadProblem, load, forget: vi.fn() }));
  render(<DrawingsScreen store={store} onOpen={onOpen} />);
  return { load, onOpen };
}

describe('DrawingsScreen (UC-38)', () => {
  it('given drawings, when shown, then each is listed by path and opens in the canvas', async () => {
    // Arrange
    const { load, onOpen } = show([
      { path: 'Home/Floor plan.excalidraw', itemId: 'd1' },
      { path: 'Sketch.excalidraw', itemId: 'd2' },
    ]);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Home/Floor plan' }));

    // Assert
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Drawings', level: 1 })).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Home/Floor plan', 'Sketch']);
    expect(onOpen).toHaveBeenCalledWith('Home/Floor plan.excalidraw');
  });

  it('given no drawings, when shown, then it says where one is made', () => {
    // Act
    show([]);

    // Assert
    expect(screen.getByText('No drawings yet: make one in the notes, with New drawing here on a folder.')).toBeTruthy();
  });

  it.each([
    [null, null, true, 'Reading the drawings…'],
    [
      null,
      { kind: 'locked' } as const,
      true,
      "The vault's keys are not on this device: unlock the vault to see its drawings.",
    ],
    [null, { kind: 'unavailable' } as const, true, 'The drawings cannot be read right now. Try again.'],
    [null, null, false, 'Drawings need a vault: sign in to a server and create or unlock it.'],
  ])('given %o and %o, when shown, then it says so', (drawings, problem, available, said) => {
    // Act
    show(drawings, problem, available);

    // Assert
    expect(screen.getByText(said)).toBeTruthy();
  });

  it.each([
    [null, true, 'Reading the drawings…'],
    [[], true, 'No drawings yet: make one in the notes, with New drawing here on a folder.'],
    [null, false, 'Drawings need a vault: sign in to a server and create or unlock it.'],
  ])('given %o, when shown, then the line that says so is a state line', (drawings, available, line) => {
    // Act
    show(drawings, null, available);

    // Assert
    expect([...screen.getByText(line).classList]).toContain('state-note');
  });
});
