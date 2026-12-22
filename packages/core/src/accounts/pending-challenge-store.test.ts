import { describe, expect, it } from 'vitest';

import { MemorySecureStorage } from '../testing/memory-secure-storage';
import type { TwoFactorChallenge } from './accounts-client';
import { PENDING_CHALLENGE_SECRET, PendingChallengeStore } from './pending-challenge-store';

// A sign-in's two-factor challenge kept between a CLI's commands (UC-02 AF-01, UC-70; the owner's decision of
// 2026-12-14): in secure storage, beside the device session, so an emailed code can answer it from a later command.

const CHALLENGE: TwoFactorChallenge = {
  kind: 'challenge',
  challengeToken: 'challenge-token',
  methods: ['App', 'Email'],
};

describe('PendingChallengeStore', () => {
  it('given a challenge kept, when loaded, then it is the same challenge, in secure storage', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new PendingChallengeStore(storage);

    // Act
    await store.save(CHALLENGE);
    const loaded = await store.load();

    // Assert
    expect(loaded).toEqual(CHALLENGE);
    expect(await storage.get(PENDING_CHALLENGE_SECRET)).not.toBeNull();
  });

  it("given the owner's sign-in's challenge kept, when loaded, then it says it is the owner's", async () => {
    // Arrange
    const store = new PendingChallengeStore(new MemorySecureStorage());

    // Act
    await store.save(CHALLENGE, { owner: true });

    // Assert
    expect(await store.load()).toEqual({ ...CHALLENGE, owner: true });
  });

  it('given a challenge kept, when a newer one is kept, then only the newer is', async () => {
    // Arrange
    const store = new PendingChallengeStore(new MemorySecureStorage());
    await store.save(CHALLENGE);

    // Act
    await store.save({ ...CHALLENGE, challengeToken: 'newer', methods: ['Email'] });

    // Assert
    expect(await store.load()).toEqual({ kind: 'challenge', challengeToken: 'newer', methods: ['Email'] });
  });

  it('given a challenge kept, when cleared, then there is none', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new PendingChallengeStore(storage);
    await store.save(CHALLENGE);

    // Act
    await store.clear();

    // Assert
    expect(await store.load()).toBeNull();
    expect(await storage.get(PENDING_CHALLENGE_SECRET)).toBeNull();
  });

  it.each([
    ['nothing', null],
    ['not JSON', 'not json'],
    ['no token', '{"methods":["App"]}'],
    ['methods that are not a list', '{"challengeToken":"t","methods":"App"}'],
  ])('given %s stored, when loaded, then there is none', async (_case, stored) => {
    // Arrange
    const storage = new MemorySecureStorage();
    if (stored !== null) {
      await storage.set(PENDING_CHALLENGE_SECRET, stored);
    }

    // Act
    const loaded = await new PendingChallengeStore(storage).load();

    // Assert
    expect(loaded).toBeNull();
  });
});
