/** Tauri's `invoke` from @tauri-apps/api/core, as the app's Tauri implementations call it (and tests fake it). */
export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
