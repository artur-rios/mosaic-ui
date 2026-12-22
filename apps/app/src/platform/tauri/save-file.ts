import type { FileToSave } from '../services';

/** The dialog plugin's `save` (@tauri-apps/plugin-dialog), as Mosaic calls it: the place chosen, or null if cancelled. */
export type SaveDialog = (options: {
  title: string;
  defaultPath: string;
  filters: { name: string; extensions: string[] }[];
}) => Promise<string | null>;

export interface SaveFileApi {
  save: SaveDialog;
  /** Writes the file at the place the dialog answered, replacing what is there (the dialog asked first). */
  write: (path: string, data: Uint8Array) => Promise<void>;
}

/** What the dialog offers to save each kind of file as, by its extension. */
function filterOf(name: string): { name: string; extensions: string[] } {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return { name: `${extension.toUpperCase()} image`, extensions: [extension] };
}

/**
 * Saves a file the app made, an exported image (UC-27 steps 2 and 3), where the User chooses: the system's save dialog,
 * then the bytes written there. The dialog lets the page write that one file and nothing else (the fs plugin's scope);
 * on Android it is a document the Storage Access Framework made, written through its address. Answers false, nothing
 * written, when the User cancels.
 */
export async function saveFileWithDialog({ save, write }: SaveFileApi, file: FileToSave): Promise<boolean> {
  const path = await save({ title: 'Save the image', defaultPath: file.name, filters: [filterOf(file.name)] });
  if (path === null) {
    return false;
  }
  await write(path, file.bytes);
  return true;
}
