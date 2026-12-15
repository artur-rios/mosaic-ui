import {
  DeviceSessionStore,
  GrantRefusedError,
  loadOrCreateDeviceKeys,
  SessionEndedError,
  type DeviceSession,
  type GrantRemoved,
  type OwnerReauthentication,
  type PlanGranted,
  type PlanName,
  type SubscriptionView,
  type TwoFactorChallenge,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import type { CliGrants, SessionTokens } from '../services';
import { createFakeServices } from '../testing';
import { adminGrant, formatAdminGrant, grantEnd, type GrantOptions } from './admin';

const STORED: DeviceSession = {
  accountId: 'owner-account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

const GRANT: SubscriptionView = {
  source: 'Grant',
  plan: 'SyncPlus',
  period: null,
  status: 'Active',
  currentPeriodEndsAt: '2099-12-31T23:59:59+00:00',
  active: true,
  scheduledChange: null,
  paysWithPix: false,
};

const CHALLENGE: TwoFactorChallenge = { kind: 'challenge', challengeToken: 'challenge', methods: ['App', 'Email'] };

type GrantAnswer = PlanGranted | GrantRemoved | TwoFactorChallenge;

interface Setup {
  answers?: (() => Promise<GrantAnswer>)[];
  interactive?: boolean;
  typed?: string[];
  stdin?: string;
  server?: boolean;
}

async function setup({
  answers = [],
  interactive = false,
  typed = [],
  stdin = 'the owner password\n',
  server = true,
}: Setup = {}) {
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save(STORED);
  await loadOrCreateDeviceKeys(storage);
  const asked: { question: string; hidden: boolean }[] = [];
  const terminal: Terminal = {
    interactive,
    ask: (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(typed.shift() ?? '');
    },
    readStdin: vi.fn(() => Promise.resolve(stdin)),
  };
  const sent: {
    what: string;
    email: string;
    plan?: PlanName;
    endsAt?: string | null;
    reauth: OwnerReauthentication;
  }[] = [];
  const tokens: (string | null)[] = [];
  const answer = (removal: boolean) => {
    const next = answers.shift();
    if (next !== undefined) {
      return next();
    }
    return Promise.resolve<GrantAnswer>(
      removal
        ? {
            kind: 'removed',
            subscription: { ...GRANT, status: 'Ended', active: false },
            vaultDeletesAt: '2027-01-14T00:00:00+00:00',
          }
        : { kind: 'granted', subscription: GRANT, replaced: 'None' },
    );
  };
  const grants = (session: SessionTokens): CliGrants => ({
    grant: (async (email: string, plan: PlanName, endsAt: string | null, reauth: OwnerReauthentication) => {
      tokens.push(await session.accessToken());
      sent.push({ what: 'grant', email, plan, endsAt, reauth });
      return answer(false);
    }) as CliGrants['grant'],
    removeGrant: (async (email: string, reauth: OwnerReauthentication) => {
      tokens.push(await session.accessToken());
      sent.push({ what: 'remove', email, reauth });
      return answer(true);
    }) as CliGrants['removeGrant'],
  });
  const services = createFakeServices({
    grants: server ? grants : null,
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    serverUrl: server ? 'https://mosaic-api.example.net' : null,
    terminal,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
  });
  return { services, sent, tokens, asked };
}

function options(changes: Partial<GrantOptions> = {}): GrantOptions {
  return { input: false, passwordStdin: true, plan: 'sync-plus', until: '2099-12-31', ...changes };
}

const warn = () => undefined;

describe('mosaic admin grant (UC-77)', () => {
  it('given a plan and a day, when granted, then the owner password and the day through its last second are sent with the session', async () => {
    // Arrange
    const { services, sent, tokens } = await setup();

    // Act
    const report = await adminGrant(services, ' grace@example.com ', options(), warn);

    // Assert
    expect(sent).toEqual([
      {
        what: 'grant',
        email: 'grace@example.com',
        plan: 'SyncPlus',
        endsAt: '2099-12-31T23:59:59.000Z',
        reauth: { password: 'the owner password' },
      },
    ]);
    expect(tokens).toEqual(['access-1']);
    expect(report).toEqual({
      server: 'https://mosaic-api.example.net',
      email: 'grace@example.com',
      granted: true,
      plan: 'SyncPlus',
      endsAt: '2099-12-31T23:59:59.000Z',
      replaced: 'None',
      subscription: GRANT,
    });
    expect(formatAdminGrant(report)).toBe(
      'grace@example.com has Sync Plus, granted until 2099-12-31. Its devices were told.',
    );
  });

  it('given no --until, when granted, then the grant has no end', async () => {
    // Arrange
    const { services, sent } = await setup({
      answers: [() => Promise.resolve({ kind: 'granted', subscription: GRANT, replaced: 'Grant' })],
    });

    // Act
    const report = await adminGrant(
      services,
      'grace@example.com',
      options({ plan: 'SyncPro', until: undefined }),
      warn,
    );

    // Assert
    expect(sent[0]).toMatchObject({ plan: 'SyncPro', endsAt: null });
    expect(formatAdminGrant(report)).toBe(
      'grace@example.com has Sync Pro, granted with no end. It replaces the grant the account had. Its devices were told.',
    );
  });

  it('given --remove, when sent, then the grant is removed and the report says when the vault is deleted', async () => {
    // Arrange
    const { services, sent } = await setup();

    // Act
    const report = await adminGrant(
      services,
      'grace@example.com',
      options({ plan: undefined, until: undefined, remove: true }),
      warn,
    );

    // Assert
    expect(sent).toEqual([{ what: 'remove', email: 'grace@example.com', reauth: { password: 'the owner password' } }]);
    expect(report).toMatchObject({ removed: true, vaultDeletesAt: '2027-01-14T00:00:00+00:00' });
    expect(formatAdminGrant(report)).toBe(
      'The grant of grace@example.com was removed: its subscription ended, and syncing stopped.\nThe server deletes its copy of the vault on 2027-01-14.',
    );
  });

  it("given a terminal, when granted, then the owner's password is asked without echo", async () => {
    // Arrange
    const { services, sent, asked } = await setup({ interactive: true, typed: ['typed password'] });

    // Act
    await adminGrant(services, 'grace@example.com', options({ input: true, passwordStdin: undefined }), warn);

    // Assert
    expect(asked).toEqual([{ question: "The owner's password: ", hidden: true }]);
    expect(sent[0]?.reauth).toEqual({ password: 'typed password' });
  });

  it('given a challenge and --code, when granted, then the code answers it with the challenge token', async () => {
    // Arrange
    const { services, sent } = await setup({ answers: [() => Promise.resolve(CHALLENGE)] });

    // Act
    await adminGrant(services, 'grace@example.com', options({ code: '123 456' }), warn);

    // Assert
    expect(sent.map((entry) => entry.reauth)).toEqual([
      { password: 'the owner password' },
      { challengeToken: 'challenge', code: '123456' },
    ]);
  });

  it('given a challenge at a terminal, when a wrong code is typed, then it may be typed again', async () => {
    // Arrange
    const warnings: string[] = [];
    const { services, sent, asked } = await setup({
      interactive: true,
      typed: ['typed password', '111111', 'abcd-efgh'],
      answers: [() => Promise.resolve(CHALLENGE), () => Promise.reject(new GrantRefusedError('code-wrong'))],
    });

    // Act
    await adminGrant(services, 'grace@example.com', options({ input: true, passwordStdin: undefined }), (code) => {
      warnings.push(code);
    });

    // Assert
    expect(sent.map((entry) => entry.reauth)).toEqual([
      { password: 'typed password' },
      { challengeToken: 'challenge', code: '111111' },
      { challengeToken: 'challenge', recoveryCode: 'abcd-efgh' },
    ]);
    expect(asked[1]?.question).toBe('Code from the authenticator app or email, or a recovery code: ');
    expect(warnings).toEqual(['code-wrong']);
  });

  it('given a challenge and the password on standard input, when no code was passed, then it asks for --code', async () => {
    // Arrange
    const { services } = await setup({ answers: [() => Promise.resolve(CHALLENGE)] });

    // Act
    const granting = adminGrant(services, 'grace@example.com', options(), warn);

    // Assert
    await expect(granting).rejects.toThrow(/pass --code/u);
  });

  it.each([['not-owner'], ['account-not-found'], ['paid-subscription-live'], ['email-ambiguous']] as const)(
    'given the server refuses with %s, when granted, then the refusal is passed on with its code',
    async (code) => {
      // Arrange
      const { services } = await setup({ answers: [() => Promise.reject(new GrantRefusedError(code))] });

      // Act
      const granting = adminGrant(services, 'grace@example.com', options(), warn);

      // Assert
      await expect(granting).rejects.toMatchObject({ code });
    },
  );

  it.each([
    [{ plan: undefined }, /--plan/u],
    [{ plan: 'sync-ultra' }, /There is no plan "sync-ultra"/u],
    [{ remove: true }, /without --plan or --until/u],
    [{ code: '1', recoveryCode: 'x' }, /not both/u],
    [{ until: '31/12/2099' }, /--until takes a day/u],
  ] as const)('given %o, when checked, then it is a usage error and nothing is sent', async (changes, message) => {
    // Arrange
    const { services, sent } = await setup();

    // Act
    const granting = adminGrant(services, 'grace@example.com', options(changes), warn);

    // Assert
    await expect(granting).rejects.toThrow(UsageError);
    await expect(granting).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });

  it('given no password on standard input, when granted, then it is a usage error and nothing is sent', async () => {
    // Arrange
    const { services, sent } = await setup({ stdin: '' });

    // Act
    const granting = adminGrant(services, 'grace@example.com', options(), warn);

    // Assert
    await expect(granting).rejects.toThrow(/password is missing/u);
    expect(sent).toEqual([]);
  });

  it('given no server, when granted, then it says there is no server to grant a plan on', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const granting = adminGrant(services, 'grace@example.com', options(), warn);

    // Assert
    await expect(granting).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('grantEnd', () => {
  it.each([
    ['2099-12-31', '2099-12-31T23:59:59.000Z'],
    ['2099-12-31T12:00:00-03:00', '2099-12-31T15:00:00.000Z'],
  ])('given %s, when read, then the grant ends at %s', (typed, end) => {
    // Act
    const read = grantEnd(typed);

    // Assert
    expect(read).toBe(end);
  });

  it.each(['2099-02-30', '2099-12-31T12:00:00', 'tomorrow'])(
    'given %s, when read, then it is a usage error',
    (typed) => {
      // Act
      const reading = () => grantEnd(typed);

      // Assert
      expect(reading).toThrow(UsageError);
    },
  );
});
