import type { Notes } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { IMAGE_MEDIA_TYPES, type ImageFormat } from '../export/image-format';
import type { FileToSave } from '../platform/services';
import { attachProblemOf, type AttachProblem } from './notes-store';

/** What is being exported (UC-27 step 1): a diagram of a note, or a drawing, and how its image is made. */
export interface ImageExportRequest {
  subject: 'diagram' | 'drawing';
  /** The name the image is offered under, without its extension. */
  name: string;
  /** The vault path of the note or the drawing it comes from. */
  from: string;
  /** Makes the image in a format: its bytes. */
  render: (format: ImageFormat) => Promise<Uint8Array>;
}

/** Where the last image was saved: a file the User chose (or a download), or the vault, at its path (AF-02). */
export type SavedImage = { where: 'file'; name: string } | { where: 'vault'; path: string };

/**
 * Why the image was not saved: it could not be made, the file could not be written, or the vault refused it as an
 * attachment (AF-02: larger than the item limit, not written, or the vault unavailable).
 */
export type ImageExportProblem = { kind: 'render' } | { kind: 'save' } | { kind: 'vault'; problem: AttachProblem };

export interface ImageExportState {
  /** The export the dialog is open for; null when none is. */
  request: ImageExportRequest | null;
  format: ImageFormat;
  /** The image is being made or saved. */
  busy: boolean;
  problem: ImageExportProblem | null;
  /** What the last export saved, for the screen to say; let go when another starts. */
  saved: SavedImage | null;
  /** How this platform saves a file: a download on the web, the system's save dialog in the apps; null if it cannot. */
  savesBy: 'download' | 'dialog' | null;
  /** Whether there is a vault to save the image into (AF-02). */
  canSaveToVault: boolean;
  /** Opens the export of a diagram or a drawing (step 1). */
  start: (request: ImageExportRequest) => void;
  /** Picks PNG or SVG (step 1). */
  choose: (format: ImageFormat) => void;
  /** Makes the image and saves it where the User says (steps 2 and 3); a cancelled dialog leaves the export open. */
  saveAs: () => Promise<void>;
  /** Makes the image and adds it to the vault as an attachment, which syncs (AF-02). */
  saveToVault: () => Promise<void>;
  /** Closes the export without saving anything. */
  cancel: () => void;
  /** Forgets the export and what the last one saved: the screen it was shown on went. */
  reset: () => void;
}

export interface ImageExportStoreOptions {
  /** Saves a file where the User chooses; null where the platform cannot. */
  saveFile: ((file: FileToSave) => Promise<boolean>) | null;
  /** The vault's notes, which add the image as an attachment; null without a vault. */
  notes: (() => Notes) | null;
  /** The web version, whose saving is a download. */
  web?: boolean;
  /** Told when an image was added to the vault, so the file tree shows it. */
  onSavedToVault?: () => void;
}

const IDLE = { request: null, format: 'png', busy: false, problem: null } as const satisfies Partial<ImageExportState>;

/**
 * Exporting a diagram or a drawing as an image (UC-27, FR-DG-07, FR-DG-08): the User picks PNG or SVG, the image is made
 * from what shows now, and saved where the User says (step 2: the save dialog in the apps, a download on the web), or into
 * the vault, where it is an attachment named and checked as any file added to a note, which sync uploads (AF-02). Nothing
 * of the image, nor its name, is ever logged.
 */
export function createImageExportStore({
  saveFile,
  notes,
  web = false,
  onSavedToVault,
}: ImageExportStoreOptions): StoreApi<ImageExportState> {
  return createStore<ImageExportState>()((set, get) => {
    /** Makes the image of the open export: its name and bytes, or null when it could not be made. */
    const make = async (): Promise<{ request: ImageExportRequest; file: FileToSave } | null> => {
      const { request, format, busy } = get();
      if (request === null || busy) {
        return null;
      }
      set({ busy: true, problem: null });
      try {
        const bytes = await request.render(format);
        return {
          request,
          file: { name: `${request.name}.${format}`, bytes, mediaType: IMAGE_MEDIA_TYPES[format] },
        };
      } catch {
        if (get().request === request) {
          set({ busy: false, problem: { kind: 'render' } });
        }
        return null;
      }
    };

    return {
      ...IDLE,
      saved: null,
      savesBy: saveFile === null ? null : web ? 'download' : 'dialog',
      canSaveToVault: notes !== null,

      start(request) {
        set({ ...IDLE, request, saved: null });
      },

      choose(format) {
        set({ format, problem: null });
      },

      async saveAs() {
        if (saveFile === null) {
          return;
        }
        const made = await make();
        if (made === null) {
          return;
        }
        try {
          const saved = await saveFile(made.file);
          if (get().request !== made.request) {
            return;
          }
          set(saved ? { ...IDLE, saved: { where: 'file', name: made.file.name } } : { busy: false });
        } catch {
          if (get().request === made.request) {
            set({ busy: false, problem: { kind: 'save' } });
          }
        }
      },

      async saveToVault() {
        if (notes === null) {
          return;
        }
        const made = await make();
        if (made === null) {
          return;
        }
        try {
          const added = await notes().addAttachment({
            name: made.file.name,
            content: made.file.bytes,
            note: made.request.from,
          });
          if (get().request === made.request) {
            set({ ...IDLE, saved: { where: 'vault', path: added.path } });
          }
          onSavedToVault?.();
        } catch (error) {
          if (get().request === made.request) {
            set({ busy: false, problem: { kind: 'vault', problem: attachProblemOf(made.file.name, error) } });
          }
        }
      },

      cancel() {
        set({ ...IDLE });
      },

      reset() {
        set({ ...IDLE, saved: null });
      },
    };
  });
}
