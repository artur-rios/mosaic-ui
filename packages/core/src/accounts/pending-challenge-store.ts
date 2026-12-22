import type { SecureStorage } from '../platform/secure-storage';
import type { TwoFactorChallenge, TwoFactorMethod } from './accounts-client';

/** Where a sign-in's challenge is kept between a CLI's commands. */
export const PENDING_CHALLENGE_SECRET = 'mosaic.sign-in-challenge';

/** A challenge kept, and whether it is the owner's sign-in's (UC-77), which its answer then says too. */
export type PendingChallenge = TwoFactorChallenge & { owner?: true };

/**
 * A sign-in's two-factor challenge (UC-02 AF-01) kept between a CLI's commands, the owner's decision of 2026-12-14: a
 * sign-in without a terminal to type the code at keeps its challenge here, in secure storage beside the device session,
 * so an emailed code answers it from the next command, as each sign-in emails a new code and retires the one before.
 * Its token is a secret: never printed, logged or reported, and removed once the challenge is answered, has ended or
 * was refused, when another sign-in starts, and at sign-out (SIGN_OUT_SECRETS). At a terminal it is never kept.
 */
export class PendingChallengeStore {
  constructor(private readonly storage: SecureStorage) {}

  /** The challenge kept, or null when there is none or what is stored is not one. */
  async load(): Promise<PendingChallenge | null> {
    const stored = await this.storage.get(PENDING_CHALLENGE_SECRET);
    if (stored === null) {
      return null;
    }
    try {
      const { challengeToken, methods, owner } = JSON.parse(stored) as {
        challengeToken?: unknown;
        methods?: unknown;
        owner?: unknown;
      };
      return typeof challengeToken === 'string' &&
        Array.isArray(methods) &&
        methods.every((method) => typeof method === 'string')
        ? {
            kind: 'challenge',
            challengeToken,
            methods: methods as TwoFactorMethod[],
            ...(owner === true ? { owner: true as const } : {}),
          }
        : null;
    } catch {
      return null;
    }
  }

  /** Keeps `challenge`; with `owner`, the owner's sign-in's, so the code answers it on the same path. */
  save(challenge: TwoFactorChallenge, options: { owner?: boolean } = {}): Promise<void> {
    return this.storage.set(
      PENDING_CHALLENGE_SECRET,
      JSON.stringify({
        challengeToken: challenge.challengeToken,
        methods: challenge.methods,
        ...(options.owner === true ? { owner: true } : {}),
      }),
    );
  }

  async clear(): Promise<void> {
    await this.storage.delete(PENDING_CHALLENGE_SECRET);
  }
}
