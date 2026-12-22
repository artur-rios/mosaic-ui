import { describe, expect, it, vi } from 'vitest';

import { RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import { FakeClock } from '../testing/fake-clock';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import type { DeviceSession } from './accounts-client';
import { DeviceSessionStore } from './device-session-store';
import { DEFAULT_RENEWAL_MARGIN_MS, DeviceSessions, type ExclusiveLock } from './device-sessions';
import { NotSignedInError, SessionEndedError, TooManyAttemptsError } from './errors';

const NOW = new Date('2026-12-04T12:00:00Z');

function sessionNumbered(n: number, accessExpiresAt = '2026-12-04T12:15:00Z'): DeviceSession {
  return {
    accountId: 'account',
    deviceId: 'device',
    accessToken: `access-${n}`,
    accessTokenExpiresAt: accessExpiresAt,
    renewalToken: `renewal-${n}`,
    renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
  };
}

interface Bed {
  store: DeviceSessionStore;
  clock: FakeClock;
  renew: ReturnType<typeof vi.fn<(token: string) => Promise<DeviceSession>>>;
  ended: ReturnType<typeof vi.fn<(reason?: string) => void>>;
  sessions: DeviceSessions;
}

async function bed(
  stored: DeviceSession | null,
  options: { lock?: ExclusiveLock; forget?: () => Promise<void> } = {},
): Promise<Bed> {
  const store = new DeviceSessionStore(new MemorySecureStorage());
  if (stored !== null) {
    await store.save(stored);
  }
  const clock = new FakeClock(NOW);
  let next = 1;
  const renew = vi.fn<(token: string) => Promise<DeviceSession>>(() => {
    next += 1;
    return Promise.resolve(sessionNumbered(next, '2026-12-04T13:00:00Z'));
  });
  const ended = vi.fn<(reason?: string) => void>();
  const sessions = new DeviceSessions({ store, renew, clock, onEnded: ended, ...options });
  return { store, clock, renew, ended, sessions };
}

describe('DeviceSessions.accessToken', () => {
  it('given no stored session, when the access token is asked for, then there is none and nothing is renewed', async () => {
    // Arrange
    const { sessions, renew } = await bed(null);

    // Act
    const token = await sessions.accessToken();

    // Assert
    expect(token).toBeNull();
    expect(renew).not.toHaveBeenCalled();
  });

  it('given an access token far from expiring, when asked for, then it is the stored one and nothing is renewed', async () => {
    // Arrange
    const { sessions, renew } = await bed(sessionNumbered(1));

    // Act
    const token = await sessions.accessToken();

    // Assert
    expect(token).toBe('access-1');
    expect(renew).not.toHaveBeenCalled();
  });

  it.each([
    ['expired', 20 * 60_000],
    ['about to expire', 15 * 60_000 - DEFAULT_RENEWAL_MARGIN_MS + 1],
  ])(
    'given an access token %s, when asked for, then the session is renewed with its renewal token and the new one stored',
    async (_case, elapsed) => {
      // Arrange
      const { sessions, renew, store, clock } = await bed(sessionNumbered(1));
      clock.advance(elapsed);

      // Act
      const token = await sessions.accessToken();

      // Assert
      expect(token).toBe('access-2');
      expect(renew).toHaveBeenCalledExactlyOnceWith('renewal-1');
      expect(await store.load()).toEqual(sessionNumbered(2, '2026-12-04T13:00:00Z'));
    },
  );

  it('given an unreadable expiry, when asked for, then the session is renewed rather than trusted', async () => {
    // Arrange
    const { sessions, renew } = await bed(sessionNumbered(1, 'not a date'));

    // Act
    const token = await sessions.accessToken();

    // Assert
    expect(token).toBe('access-2');
    expect(renew).toHaveBeenCalledOnce();
  });

  it.each<[string, Error]>([
    ['unreachable', new RemoteUnavailableError()],
    ['slow', new RemoteTimeoutError()],
  ])(
    'given the server %s, when an expired token is asked for, then the stored one is answered and the session kept (AF-03)',
    async (_case, error) => {
      // Arrange
      const { sessions, renew, store, clock, ended } = await bed(sessionNumbered(1));
      renew.mockRejectedValueOnce(error);
      clock.advance(20 * 60_000);

      // Act
      const token = await sessions.accessToken();

      // Assert
      expect(token).toBe('access-1');
      expect(await store.load()).toEqual(sessionNumbered(1));
      expect(ended).not.toHaveBeenCalled();
    },
  );

  it('given the session has ended, when an expired token is asked for, then the stored session is removed and the app told (AF-01)', async () => {
    // Arrange
    const { sessions, renew, store, clock, ended } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new SessionEndedError());
    clock.advance(20 * 60_000);

    // Act
    const act = sessions.accessToken();

    // Assert
    await expect(act).rejects.toBeInstanceOf(SessionEndedError);
    expect(await store.load()).toBeNull();
    expect(ended).toHaveBeenCalledOnce();
  });

  it("given the session has ended, when it is found so, then the device's other secrets are forgotten before the app is told (UC-08 step 5)", async () => {
    // Arrange
    const order: string[] = [];
    const forget = vi.fn(async () => {
      order.push((await store.load()) === null ? 'forgot-after-clear' : 'forgot-before-clear');
    });
    const { sessions, renew, store, clock, ended } = await bed(sessionNumbered(1), { forget });
    ended.mockImplementation(() => order.push('told'));
    renew.mockRejectedValueOnce(new SessionEndedError());
    clock.advance(20 * 60_000);

    // Act
    const act = sessions.accessToken();

    // Assert
    await expect(act).rejects.toBeInstanceOf(SessionEndedError);
    expect(order).toEqual(['forgot-after-clear', 'told']);
  });

  it('given the session has ended and forgetting the rest fails, when it is found so, then it still reads as ended and the app is told', async () => {
    // Arrange
    const forget = vi.fn(() => Promise.reject(new Error('secure storage refused')));
    const { sessions, renew, store, clock, ended } = await bed(sessionNumbered(1), { forget });
    renew.mockRejectedValueOnce(new SessionEndedError());
    clock.advance(20 * 60_000);

    // Act
    const act = sessions.accessToken();

    // Assert
    await expect(act).rejects.toBeInstanceOf(SessionEndedError);
    expect(await store.load()).toBeNull();
    expect(ended).toHaveBeenCalledOnce();
  });

  it('given the server cannot be reached, when an expired token is asked for, then nothing is forgotten', async () => {
    // Arrange
    const forget = vi.fn(() => Promise.resolve());
    const { sessions, renew, clock } = await bed(sessionNumbered(1), { forget });
    renew.mockRejectedValueOnce(new RemoteUnavailableError());
    clock.advance(20 * 60_000);

    // Act
    await sessions.accessToken();

    // Assert
    expect(forget).not.toHaveBeenCalled();
  });

  it('given several requests needing a renewal at once, when they ask for the token, then one renewal serves them all', async () => {
    // Arrange
    const { sessions, renew, clock } = await bed(sessionNumbered(1));
    clock.advance(20 * 60_000);

    // Act
    const tokens = await Promise.all([sessions.accessToken(), sessions.accessToken(), sessions.accessToken()]);

    // Assert
    expect(tokens).toEqual(['access-2', 'access-2', 'access-2']);
    expect(renew).toHaveBeenCalledExactlyOnceWith('renewal-1');
  });

  it('given a renewal that failed, when the token is asked for again, then it is renewed anew', async () => {
    // Arrange
    const { sessions, renew, clock } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new RemoteUnavailableError());
    clock.advance(20 * 60_000);
    await sessions.accessToken();

    // Act
    const token = await sessions.accessToken();

    // Assert
    expect(token).toBe('access-2');
    expect(renew).toHaveBeenCalledTimes(2);
  });
});

describe('DeviceSessions.refused', () => {
  it('given the server refused the current access token, when told, then the session is renewed and the new token answered', async () => {
    // Arrange
    const { sessions, renew } = await bed(sessionNumbered(1));

    // Act
    const token = await sessions.refused('access-1');

    // Assert
    expect(token).toBe('access-2');
    expect(renew).toHaveBeenCalledExactlyOnceWith('renewal-1');
  });

  it('given the session was renewed since the refused token was sent, when told, then the newer token is answered without renewing', async () => {
    // Arrange
    const { sessions, renew } = await bed(sessionNumbered(3));

    // Act
    const token = await sessions.refused('access-1');

    // Assert
    expect(token).toBe('access-3');
    expect(renew).not.toHaveBeenCalled();
  });

  it('given no stored session, when told of a refusal, then there is no token', async () => {
    // Arrange
    const { sessions } = await bed(null);

    // Act
    const token = await sessions.refused('access-1');

    // Assert
    expect(token).toBeNull();
  });

  it('given Heimdall unavailable, when told of a refusal, then the renewal fails as unavailable and the session is kept (AF-03)', async () => {
    // Arrange
    const { sessions, renew, store } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new RemoteUnavailableError());

    // Act
    const act = sessions.refused('access-1');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(await store.load()).toEqual(sessionNumbered(1));
  });
});

describe('DeviceSessions.renew', () => {
  it('given a stored session, when renewed now, then the new session is stored and answered whatever its expiry', async () => {
    // Arrange
    const { sessions, store } = await bed(sessionNumbered(1));

    // Act
    const renewed = await sessions.renew();

    // Assert
    expect(renewed.accessToken).toBe('access-2');
    expect(await store.load()).toEqual(renewed);
  });

  it('given no stored session, when renewed, then the device is not signed in', async () => {
    // Arrange
    const { sessions, renew } = await bed(null);

    // Act
    const act = sessions.renew();

    // Assert
    await expect(act).rejects.toBeInstanceOf(NotSignedInError);
    expect(renew).not.toHaveBeenCalled();
  });

  it('given the session was signed out while a renewal waited, when it runs, then the device is not signed in', async () => {
    // Arrange
    const { sessions, store, renew } = await bed(sessionNumbered(1), {
      lock: async (task) => {
        await store.clear();
        return task();
      },
    });

    // Act
    const act = sessions.renew();

    // Assert
    await expect(act).rejects.toBeInstanceOf(NotSignedInError);
    expect(renew).not.toHaveBeenCalled();
  });

  it('given a lock shared with another tab that renewed first, when this one renews, then it takes the stored session instead of spending the used token', async () => {
    // Arrange
    const { sessions, store, renew } = await bed(sessionNumbered(1), {
      lock: async (task) => {
        await store.save(sessionNumbered(7));
        return task();
      },
    });

    // Act
    const token = await sessions.refused('access-1');

    // Assert
    expect(token).toBe('access-7');
    expect(renew).not.toHaveBeenCalled();
  });

  it('given any other failure, when renewed, then it is passed on and the session kept', async () => {
    // Arrange
    const { sessions, renew, store, ended } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new Error('boom'));

    // Act
    const act = sessions.renew();

    // Assert
    await expect(act).rejects.toThrow('boom');
    expect(await store.load()).toEqual(sessionNumbered(1));
    expect(ended).not.toHaveBeenCalled();
  });
});

describe('DeviceSessions, when the server limits renewals (NFR-08)', () => {
  it('given a renewal refused for too many attempts, when the token is asked for, then the stored one is answered and the session kept, as offline (AF-03)', async () => {
    // Arrange
    const { sessions, renew, store, clock, ended } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new TooManyAttemptsError(30));
    clock.advance(20 * 60_000);

    // Act
    const token = await sessions.accessToken();

    // Assert
    expect(token).toBe('access-1');
    expect(await store.load()).toEqual(sessionNumbered(1));
    expect(ended).not.toHaveBeenCalled();
  });

  it('given a renewal refused with a wait, when the token is asked for during the wait, then the server is not asked again until it is over', async () => {
    // Arrange
    const { sessions, renew, clock } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new TooManyAttemptsError(30));
    clock.advance(20 * 60_000);
    await sessions.accessToken();

    // Act
    clock.advance(29_000);
    const duringTheWait = await sessions.accessToken();
    const callsDuringTheWait = renew.mock.calls.length;
    clock.advance(1_000);
    const afterTheWait = await sessions.accessToken();

    // Assert
    expect(duringTheWait).toBe('access-1');
    expect(callsDuringTheWait).toBe(1);
    expect(afterTheWait).toBe('access-2');
    expect(renew).toHaveBeenCalledTimes(2);
  });

  it('given a renewal refused with a wait, when a request is refused or a renewal asked for during it, then it fails with the time left and the session is kept', async () => {
    // Arrange
    const { sessions, renew, store, clock } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new TooManyAttemptsError(30));
    const first = await sessions.refused('access-1').catch((error: unknown) => error);
    clock.advance(10_000);

    // Act
    const second = await sessions.renew().catch((error: unknown) => error);

    // Assert
    expect(first).toBeInstanceOf(TooManyAttemptsError);
    expect(second).toBeInstanceOf(TooManyAttemptsError);
    expect((second as TooManyAttemptsError).retryAfterSeconds).toBe(20);
    expect(renew).toHaveBeenCalledOnce();
    expect(await store.load()).toEqual(sessionNumbered(1));
  });
});

describe('DeviceSessions.end', () => {
  it('given a stored session, when the server says it ended, then it is removed with the rest and the app told why', async () => {
    // Arrange (UC-14 step 5): the hub told the device it was removed.
    const forget = vi.fn(() => Promise.resolve());
    const { sessions, renew, store, ended } = await bed(sessionNumbered(1), { forget });

    // Act
    await sessions.end('removed');

    // Assert
    expect(await store.load()).toBeNull();
    expect(forget).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith('removed');
    expect(renew).not.toHaveBeenCalled();
  });

  it('given no stored session, when it is ended, then nothing is removed nor told twice', async () => {
    // Arrange
    const forget = vi.fn(() => Promise.resolve());
    const { sessions, ended } = await bed(null, { forget });

    // Act
    await sessions.end('removed');

    // Assert
    expect(forget).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
  });

  it('given forgetting the rest fails, when it is ended, then it still reads as ended and the app is told', async () => {
    // Arrange
    const { sessions, store, ended } = await bed(sessionNumbered(1), { forget: () => Promise.reject(new Error('x')) });

    // Act
    await sessions.end('account-closed');

    // Assert
    expect(await store.load()).toBeNull();
    expect(ended).toHaveBeenCalledWith('account-closed');
  });

  it('given a renewal finds the session ended, when the app is told, then the reason is that it ended', async () => {
    // Arrange
    const { sessions, renew, ended } = await bed(sessionNumbered(1));
    renew.mockRejectedValueOnce(new SessionEndedError());

    // Act
    await sessions.renew().catch(() => undefined);

    // Assert
    expect(ended).toHaveBeenCalledWith('ended');
  });
});
