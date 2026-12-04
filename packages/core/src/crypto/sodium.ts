import sodium from 'libsodium-wrappers-sumo';

/** libsodium.js, once its WebAssembly is ready: the only cryptography the core uses (Technology Stack §3.1). */
export async function loadSodium(): Promise<typeof sodium> {
  await sodium.ready;
  return sodium;
}
