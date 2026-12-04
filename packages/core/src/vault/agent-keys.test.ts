import { describe, expect, it } from 'vitest';

import { toBase64 } from '../encoding';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { AGENT_KEYS_SECRET, AgentKeyStore } from './agent-keys';

describe('AgentKeyStore', () => {
  it("given an agent device's projects' keys, when saved and loaded, then they are the same keys under the agent keys' name", async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new AgentKeyStore(storage);
    const key = new Uint8Array(32).fill(4);

    // Act
    await store.save({ contentKeys: new Map([['project-key', key]]) });
    const loaded = await store.load();

    // Assert
    expect(loaded?.contentKeys).toEqual(new Map([['project-key', key]]));
    expect(await storage.get(AGENT_KEYS_SECRET)).not.toBeNull();
  });

  it.each([
    ['nothing stored', null],
    ['not JSON', 'agent keys'],
    ['another format', JSON.stringify({ format: 2, contentKeys: {} })],
    ['no keys', JSON.stringify({ format: 1, contentKeys: {} })],
    ['a short key', JSON.stringify({ format: 1, contentKeys: { id: toBase64(new Uint8Array(8)) } })],
    ['a key that is not text', JSON.stringify({ format: 1, contentKeys: { id: 7 } })],
  ])('given %s, when loaded, then the device holds no keys', async (_case, stored) => {
    // Arrange
    const storage = new MemorySecureStorage();
    if (stored !== null) {
      await storage.set(AGENT_KEYS_SECRET, stored);
    }

    // Act
    const loaded = await new AgentKeyStore(storage).load();

    // Assert
    expect(loaded).toBeNull();
  });

  it('given saved keys, when cleared, then none are left', async () => {
    // Arrange
    const store = new AgentKeyStore(new MemorySecureStorage());
    await store.save({ contentKeys: new Map([['project-key', new Uint8Array(32)]]) });

    // Act
    const cleared = await store.clear();

    // Assert
    expect(cleared).toBe(true);
    expect(await store.load()).toBeNull();
  });
});
