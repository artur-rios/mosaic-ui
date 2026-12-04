import type sodium from 'libsodium-wrappers-sumo';

export type Sodium = typeof sodium;

let loading: Promise<Sodium> | undefined;

/**
 * libsodium.js, once its WebAssembly is ready: the only cryptography the core uses (Technology Stack §3.1). It is
 * loaded on first use, in a chunk of its own, so the app starts without waiting for it.
 */
export function loadSodium(): Promise<Sodium> {
  loading ??= import('libsodium-wrappers-sumo').then(async ({ default: library }) => {
    await library.ready;
    return library;
  });
  return loading;
}
