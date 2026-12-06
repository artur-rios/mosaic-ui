import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DIAGRAM_COLORS, renderMermaidImage } from '../diagrams/mermaid';
import type { FileToSave } from '../platform/services';
import { createImageExportStore } from '../stores/image-export-store';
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

describe('NotesScreen exporting diagrams (UC-27, FR-DG-07)', () => {
  async function exporting(theme: Theme) {
    const saved: FileToSave[] = [];
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
    // As the app composes them: an image added to the vault shows in the tree.
    const exports = createImageExportStore({
      saveFile: (file) => {
        saved.push(file);
        return Promise.resolve(true);
      },
      notes: () => notes,
      onSavedToVault: () => void notesStore.getState().refresh(),
    });
    render(<NotesScreen store={notesStore} theme={theme} exports={exports} />);
    const user = userEvent.setup();
    await user.click(
      await within(screen.getByRole('navigation', { name: 'Files' })).findByRole('button', { name: 'Plan' }),
    );
    return { user, saved };
  }

  it("given a diagram in live preview, when exported as SVG, then its image in the theme's colors is saved under the note's name", async () => {
    // Arrange
    const { user, saved } = await exporting('dark');

    // Act
    await user.click(await screen.findByRole('button', { name: 'Export the diagram' }));
    const dialog = screen.getByRole('dialog', { name: 'Export the diagram' });
    await user.click(within(dialog).getByRole('radio', { name: 'SVG' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save as…' }));

    // Assert
    const image = renderMermaidImage('flowchart LR\n  A[Start] --> B[Done]', 'dark');
    expect(saved.map((file) => [file.name, new TextDecoder().decode(file.bytes)])).toEqual([
      ['Plan diagram.svg', 'svg' in image ? image.svg : ''],
    ]);
    expect(screen.getByText('Saved “Plan diagram.svg”.')).toBeTruthy();
  });

  it('given a diagram in read mode, when exported into the vault, then it is an attachment and the tree shows it (AF-02)', async () => {
    // Arrange
    const { user } = await exporting('light');
    await user.click(screen.getByRole('button', { name: 'Read' }));
    const read = screen.getByRole('article', { name: 'Plan' });

    // Act
    await user.click(await within(read).findByRole('button', { name: 'Export the diagram' }));
    await user.click(screen.getByRole('radio', { name: 'SVG' }));
    await user.click(screen.getByRole('button', { name: 'Save to the vault' }));

    // Assert
    expect(await screen.findByText('Saved to the vault as “attachments/Plan diagram.svg”.')).toBeTruthy();
    expect(new TextDecoder().decode(await vault.read('attachments/Plan diagram.svg'))).toContain('<svg');
    const tree = screen.getByRole('navigation', { name: 'Files' });
    expect(await within(tree).findByText('Plan diagram.svg')).toBeTruthy();
  });

  it('given an invalid diagram, when shown, then no export is offered (AF-01)', async () => {
    // Arrange
    await vault.write('Plan.md', new TextEncoder().encode('# Plan\n\n```mermaid\nflowchart LR\n  A --> [[[\n```\n'));

    // Act
    await exporting('light');

    // Assert
    await screen.findByText('This diagram cannot be drawn.');
    expect(screen.queryByRole('button', { name: 'Export the diagram' })).toBeNull();
  });
});
