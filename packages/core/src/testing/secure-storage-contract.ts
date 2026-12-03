import { describe, expect, it } from 'vitest';

import type { SecureStorage } from '../platform/secure-storage';

/**
 * The behavior every SecureStorage shares, run against each implementation (the in-memory fake, the CLI's
 * keychain and key file), so that the fake used by unit tests behaves like the real ones.
 */
export function describeSecureStorageContract(name: string, create: () => Promise<SecureStorage>): void {
  describe(`${name} (SecureStorage contract)`, () => {
    it('given no secret under a name, when read, then answers null', async () => {
      // Arrange
      const storage = await create();

      // Act
      const secret = await storage.get('device-signing-key');

      // Assert
      expect(secret).toBeNull();
    });

    it('given a stored secret, when read, then answers it', async () => {
      // Arrange
      const storage = await create();
      await storage.set('device-signing-key', 'c2VjcmV0');

      // Act
      const secret = await storage.get('device-signing-key');

      // Assert
      expect(secret).toBe('c2VjcmV0');
    });

    it('given a stored secret, when set again, then answers the new one', async () => {
      // Arrange
      const storage = await create();
      await storage.set('device-session', 'first');

      // Act
      await storage.set('device-session', 'second');

      // Assert
      expect(await storage.get('device-session')).toBe('second');
    });

    it('given two names, when both are set, then each keeps its own secret', async () => {
      // Arrange
      const storage = await create();

      // Act
      await storage.set('vault-key', 'one');
      await storage.set('device-session', 'two');

      // Assert
      expect(await storage.get('vault-key')).toBe('one');
      expect(await storage.get('device-session')).toBe('two');
    });

    it('given a stored secret, when deleted, then answers true and it is gone', async () => {
      // Arrange
      const storage = await create();
      await storage.set('vault-key', 'secret');

      // Act
      const deleted = await storage.delete('vault-key');

      // Assert
      expect(deleted).toBe(true);
      expect(await storage.get('vault-key')).toBeNull();
    });

    it('given no secret under a name, when deleted, then answers false', async () => {
      // Arrange
      const storage = await create();

      // Act
      const deleted = await storage.delete('vault-key');

      // Assert
      expect(deleted).toBe(false);
    });
  });
}
