import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DIAGRAM_COLORS } from '../diagrams/mermaid';
import { createNotesStore } from '../stores/notes-store';
import type { Theme } from '../theme/theme';
import { NotesScreen } from './NotesScreen';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const NOTE = '# Plan\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n\nAfter.\n';

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault });
  const engine = new SyncEngine({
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
  await vault.write('Plan.md', new TextEncoder().encode(NOTE));
});

afterEach(() => {
  close();
});

async function opened(theme: Theme) {
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  const view = render(<NotesScreen store={notesStore} theme={theme} />);
  const user = userEvent.setup();
  const tree = screen.getByRole('navigation', { name: 'Files' });
  await user.click(await within(tree).findByRole('button', { name: 'Plan' }));
  return {
    user,
    switchTo: (next: Theme) => {
      view.rerender(<NotesScreen store={notesStore} theme={next} />);
    },
  };
}

function colorsOf(image: HTMLElement): string {
  return decodeURIComponent((image as HTMLImageElement).src);
}

describe('NotesScreen diagrams (UC-25)', () => {
  it('given a note with a Mermaid block, when it opens and is read, then its diagram shows in the theme’s colors', async () => {
    // Arrange
    const { user } = await opened('dark');
    const written = await screen.findByRole('img', { name: 'Mermaid diagram' });

    // Act
    await user.click(screen.getByRole('button', { name: 'Read' }));

    // Assert
    const read = screen.getByRole('article', { name: 'Plan' });
    const image = await within(read).findByRole('img', { name: 'Mermaid diagram' });
    expect(colorsOf(written)).toContain(`--pele-fg:${DIAGRAM_COLORS.dark.fg};`);
    expect(colorsOf(image)).toContain(`--pele-fg:${DIAGRAM_COLORS.dark.fg};`);
  });

  it('given the theme switched, when the note is open, then its diagram is drawn again in the new colors (AF-02)', async () => {
    // Arrange
    const { switchTo } = await opened('light');
    expect(colorsOf(await screen.findByRole('img', { name: 'Mermaid diagram' }))).toContain(
      `--pele-fg:${DIAGRAM_COLORS.light.fg};`,
    );

    // Act
    switchTo('dark');

    // Assert
    await vi.waitFor(() => {
      expect(colorsOf(screen.getByRole('img', { name: 'Mermaid diagram' }))).toContain(
        `--pele-fg:${DIAGRAM_COLORS.dark.fg};`,
      );
    });
  });
});
