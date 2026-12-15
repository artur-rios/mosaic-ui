import { describe, expect, it } from 'vitest';

import { fromBase64 } from '../encoding';
import {
  RemoteBadResponseError,
  RemoteRefusedError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import { AccountsClient, DEFAULT_RETRY_AFTER_SECONDS, type Registration, type SignIn } from './accounts-client';
import {
  AccountEmailUnknownError,
  AgentDeviceRefusedError,
  AlreadyRegisteredError,
  ChallengeExpiredError,
  CredentialsWrongError,
  GoogleEmailHasPasswordError,
  GoogleEmailUnverifiedError,
  GoogleSignInFailedError,
  InviteOnlyError,
  InvitationUnusableError,
  PasswordResetRefusedError,
  ReauthenticationFailedError,
  RegistrationRefusedError,
  ResetLinkUnusableError,
  SessionEndedError,
  SignInRefusedError,
  TooManyAttemptsError,
  TwoFactorCodeWrongError,
} from './errors';
import { SERVER_MESSAGES } from './server-messages';

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function accounts(response: () => Response) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = (url, init) => {
    requests.push({ url, init });
    return Promise.resolve(response());
  };
  return {
    client: new AccountsClient(new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch })),
    requests,
  };
}

const session = {
  accountId: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f',
  deviceId: '7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const registration: Registration = {
  invitationCode: 'ABCD-EFGH-IJKL',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'correct horse battery',
  device: {
    name: 'Firefox on Linux',
    platform: 'Web',
    client: 'App',
    encryptionPublicKey: new Uint8Array(32).fill(1),
    signingPublicKey: new Uint8Array(32).fill(2),
  },
};

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(init?.body as string) as Record<string, unknown>;
}

describe('AccountsClient.checkInvitation', () => {
  it.each([true, false])('given the server says %s, when a code is checked, then answers it', async (valid) => {
    // Arrange
    const { client, requests } = accounts(() => answer(200, { data: { valid } }));

    // Act
    const result = await client.checkInvitation('ABCD-EFGH-IJKL');

    // Assert
    expect(result).toBe(valid);
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/invitations/check');
    expect(requests[0]?.init.method).toBe('POST');
    expect(bodyOf(requests[0]?.init)).toEqual({ code: 'ABCD-EFGH-IJKL' });
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
  });

  it('given an answer without the validity, when a code is checked, then fails as a bad response', async () => {
    // Arrange
    const { client } = accounts(() => answer(200, { data: {} }));

    // Act
    const act = client.checkInvitation('ABCD-EFGH-IJKL');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given too many attempts, when a code is checked, then fails with the wait the server asked for', async () => {
    // Arrange
    const { client } = accounts(() =>
      answer(429, { errors: [SERVER_MESSAGES.tooManyAttempts] }, { 'Retry-After': '17' }),
    );

    // Act
    const error = await client.checkInvitation('ABCD-EFGH-IJKL').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(TooManyAttemptsError);
    expect((error as TooManyAttemptsError).retryAfterSeconds).toBe(17);
  });

  it('given the check is unavailable, when a code is checked, then fails as unavailable', async () => {
    // Arrange
    const { client } = accounts(() => answer(503, { errors: ['Invitations cannot be checked right now.'] }));

    // Act
    const act = client.checkInvitation('ABCD-EFGH-IJKL');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});

describe('AccountsClient.register', () => {
  it('given a registration, when sent, then posts it with the public keys in base64 and answers the session', async () => {
    // Arrange
    const { client, requests } = accounts(() => answer(201, { data: session, messages: ['Your account is ready.'] }));

    // Act
    const result = await client.register(registration);

    // Assert
    expect(result).toEqual(session);
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/register');
    const body = bodyOf(requests[0]?.init);
    expect(body).toMatchObject({
      invitationCode: 'ABCD-EFGH-IJKL',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'correct horse battery',
      device: { name: 'Firefox on Linux', platform: 'Web', client: 'App' },
    });
    const device = body.device as Record<string, string>;
    expect(fromBase64(device.encryptionPublicKey ?? '')).toEqual(new Uint8Array(32).fill(1));
    expect(fromBase64(device.signingPublicKey ?? '')).toEqual(new Uint8Array(32).fill(2));
  });

  it('given an answer missing a token, when registered, then fails as a bad response', async () => {
    // Arrange
    const { client } = accounts(() => answer(201, { data: { ...session, renewalToken: '' } }));

    // Act
    const act = client.register(registration);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given an unusable invitation, when registered, then fails as such', async () => {
    // Arrange
    const { client } = accounts(() => answer(400, { errors: [SERVER_MESSAGES.invitationUnusable] }));

    // Act
    const act = client.register(registration);

    // Assert
    await expect(act).rejects.toBeInstanceOf(InvitationUnusableError);
  });

  it('given refused fields, when registered, then names each field with its first message', async () => {
    // Arrange
    const { client } = accounts(() =>
      answer(400, {
        errors: [
          SERVER_MESSAGES.nameRequired,
          SERVER_MESSAGES.emailInvalid,
          SERVER_MESSAGES.emailTooLong,
          SERVER_MESSAGES.passwordTooShort,
        ],
      }),
    );

    // Act
    const error = await client.register(registration).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RegistrationRefusedError);
    expect((error as RegistrationRefusedError).fields).toEqual({
      name: SERVER_MESSAGES.nameRequired,
      email: SERVER_MESSAGES.emailInvalid,
      password: SERVER_MESSAGES.passwordTooShort,
    });
  });

  it.each([
    ['a message that names no field', [SERVER_MESSAGES.nameRequired, "The device's platform is not valid."]],
    ['no message', []],
  ])('given a 400 with %s, when registered, then stays a refusal', async (_case, errors) => {
    // Arrange
    const { client } = accounts(() => answer(400, { errors }));

    // Act
    const error = await client.register(registration).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteRefusedError);
  });

  it('given an address that already has an account, when registered, then says to sign in instead', async () => {
    // Arrange
    const { client } = accounts(() => answer(409, { errors: [SERVER_MESSAGES.alreadyRegistered] }));

    // Act
    const act = client.register(registration);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AlreadyRegisteredError);
  });

  it('given too many attempts without a wait, when registered, then waits the default', async () => {
    // Arrange
    const { client } = accounts(() => answer(429, { errors: [SERVER_MESSAGES.tooManyAttempts] }));

    // Act
    const error = await client.register(registration).catch((caught: unknown) => caught);

    // Assert
    expect((error as TooManyAttemptsError).retryAfterSeconds).toBe(DEFAULT_RETRY_AFTER_SECONDS);
  });

  it('given registration is unavailable, when registered, then fails as unavailable', async () => {
    // Arrange
    const { client } = accounts(() => answer(503, { errors: [SERVER_MESSAGES.registrationUnavailable] }));

    // Act
    const act = client.register(registration);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('given a network failure, when registered, then fails as unavailable', async () => {
    // Arrange
    const fetch: FetchLike = () => Promise.reject(new TypeError('Failed to fetch'));
    const client = new AccountsClient(new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch }));

    // Act
    const act = client.register(registration);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});

const device: Registration['device'] = registration.device;

const signIn: SignIn = { email: 'ada@example.com', password: 'an old password', device };

describe('AccountsClient.signIn', () => {
  it('given the right credentials, when signed in, then posts them with the public keys and answers the session and whether there is a vault', async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: { ...session, requiresTwoFactor: false, hasVault: true } }),
    );

    // Act
    const result = await client.signIn(signIn);

    // Assert
    expect(result).toEqual({ kind: 'signed-in', session, hasVault: true });
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/login');
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
    const body = bodyOf(requests[0]?.init);
    expect(body).toMatchObject({
      email: 'ada@example.com',
      password: 'an old password',
      device: { name: 'Firefox on Linux', platform: 'Web', client: 'App' },
    });
    expect(fromBase64((body.device as Record<string, string>).signingPublicKey ?? '')).toEqual(
      new Uint8Array(32).fill(2),
    );
  });

  it('given a two-factor challenge, when signed in, then answers the challenge and the methods Mosaic knows', async () => {
    // Arrange
    const { client } = accounts(() =>
      answer(200, {
        data: { requiresTwoFactor: true, challengeToken: 'challenge', twoFactorMethods: ['App', 'Sms', 'Email'] },
      }),
    );

    // Act
    const result = await client.signIn(signIn);

    // Assert
    expect(result).toEqual({ kind: 'challenge', challengeToken: 'challenge', methods: ['App', 'Email'] });
  });

  it.each([
    ['a challenge without its token', { requiresTwoFactor: true, twoFactorMethods: ['App'] }],
    ['a session without whether there is a vault', { ...session, requiresTwoFactor: false }],
    ['a session without its renewal token', { ...session, renewalToken: null, hasVault: false }],
  ])('given %s, when signed in, then fails as a bad response', async (_case, data) => {
    // Arrange
    const { client } = accounts(() => answer(200, { data }));

    // Act
    const act = client.signIn(signIn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given wrong credentials, when signed in, then fails as such without saying which', async () => {
    // Arrange
    const { client } = accounts(() => answer(401, { errors: [SERVER_MESSAGES.credentialsWrong] }));

    // Act
    const act = client.signIn(signIn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(CredentialsWrongError);
  });

  it('given refused fields, when signed in, then names each field', async () => {
    // Arrange
    const { client } = accounts(() =>
      answer(400, { errors: [SERVER_MESSAGES.emailInvalid, SERVER_MESSAGES.passwordRequired] }),
    );

    // Act
    const error = await client.signIn(signIn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(SignInRefusedError);
    expect((error as SignInRefusedError).fields).toEqual({
      email: SERVER_MESSAGES.emailInvalid,
      password: SERVER_MESSAGES.passwordRequired,
    });
  });

  it.each([
    [429, { 'Retry-After': '12' }, TooManyAttemptsError],
    [503, {}, RemoteUnavailableError],
    [401, {}, RemoteRefusedError],
  ])('given a %s, when signed in, then fails with the matching error', async (status, headers, expected) => {
    // Arrange
    const { client } = accounts(() => answer(status, { errors: [] }, headers));

    // Act
    const act = client.signIn(signIn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(expected);
  });
});

describe('AccountsClient.verifyTwoFactor', () => {
  it('given a code, when the challenge is answered, then posts it with the device and answers the session', async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: { ...session, requiresTwoFactor: false, hasVault: false } }),
    );

    // Act
    const result = await client.verifyTwoFactor({ challengeToken: 'challenge', code: '123456', device });

    // Assert
    expect(result).toEqual({ kind: 'signed-in', session, hasVault: false });
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/2fa/verify');
    const body = bodyOf(requests[0]?.init);
    expect(body).toMatchObject({ challengeToken: 'challenge', code: '123456', recoveryCode: null });
    expect(body.device).toMatchObject({ platform: 'Web', client: 'App' });
  });

  it('given a recovery code, when the challenge is answered, then sends it instead of a code', async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: { ...session, requiresTwoFactor: false, hasVault: false } }),
    );

    // Act
    await client.verifyTwoFactor({ challengeToken: 'challenge', recoveryCode: 'ABCD-EFGH-IJKL-MNOP', device });

    // Assert
    expect(bodyOf(requests[0]?.init)).toMatchObject({ code: null, recoveryCode: 'ABCD-EFGH-IJKL-MNOP' });
  });

  it.each([
    [401, SERVER_MESSAGES.codeWrong, TwoFactorCodeWrongError],
    [400, SERVER_MESSAGES.codeWrong, TwoFactorCodeWrongError],
    [401, SERVER_MESSAGES.challengeExpired, ChallengeExpiredError],
    [400, SERVER_MESSAGES.challengeExpired, ChallengeExpiredError],
    [401, SERVER_MESSAGES.credentialsWrong, CredentialsWrongError],
    [400, SERVER_MESSAGES.codeRequired, SignInRefusedError],
  ])(
    'given a %s saying "%s", when the challenge is answered, then fails as such',
    async (status, message, expected) => {
      // Arrange
      const { client } = accounts(() => answer(status, { errors: [message] }));

      // Act
      const act = client.verifyTwoFactor({ challengeToken: 'challenge', code: '000000', device });

      // Assert
      await expect(act).rejects.toBeInstanceOf(expected);
    },
  );
});

describe('AccountsClient.resendTwoFactorCode', () => {
  it('given a challenge, when a new code is asked for, then posts only the challenge', async () => {
    // Arrange
    const { client, requests } = accounts(() => answer(200, { data: {}, messages: [SERVER_MESSAGES.codeResent] }));

    // Act
    await client.resendTwoFactorCode('challenge');

    // Assert
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/2fa/challenge/resend');
    expect(bodyOf(requests[0]?.init)).toEqual({ challengeToken: 'challenge' });
  });

  it('given too many attempts, when a new code is asked for, then fails with the wait', async () => {
    // Arrange
    const { client } = accounts(() => answer(429, { errors: [] }, { 'Retry-After': '30' }));

    // Act
    const error = await client.resendTwoFactorCode('challenge').catch((caught: unknown) => caught);

    // Assert
    expect((error as TooManyAttemptsError).retryAfterSeconds).toBe(30);
  });
});

describe('AccountsClient.signInWithGoogle', () => {
  const googleSignIn = {
    idToken: 'google.id.token',
    nonce: 'the-nonce',
    invitationCode: null,
    device: registration.device,
  };

  it('given a Google ID token, when signed in, then posts it with the nonce, no code and the public keys and answers the session', async () => {
    // Arrange
    const { client, requests } = accounts(() => answer(200, { data: { ...session, hasVault: true } }));

    // Act
    const result = await client.signInWithGoogle(googleSignIn);

    // Assert
    expect(result).toEqual({ kind: 'signed-in', session, hasVault: true });
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/google');
    expect(requests[0]?.init.method).toBe('POST');
    const body = bodyOf(requests[0]?.init);
    expect(body).toMatchObject({ idToken: 'google.id.token', nonce: 'the-nonce', invitationCode: null });
    expect(body.device).toMatchObject({ platform: 'Web', client: 'App' });
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
  });

  it('given an invitation code, when signed in, then sends it', async () => {
    // Arrange
    const { client, requests } = accounts(() => answer(200, { data: { ...session, hasVault: false } }));

    // Act
    await client.signInWithGoogle({ ...googleSignIn, invitationCode: 'ABCD-EFGH-IJKL' });

    // Assert
    expect(bodyOf(requests[0]?.init).invitationCode).toBe('ABCD-EFGH-IJKL');
  });

  it.each([
    ['a token the server did not accept (AF-02)', 401, SERVER_MESSAGES.googleSignInFailed, GoogleSignInFailedError],
    ['no valid invitation (AF-01)', 403, SERVER_MESSAGES.inviteOnly, InviteOnlyError],
    ['an email with a password identity', 409, SERVER_MESSAGES.googleEmailHasPassword, GoogleEmailHasPasswordError],
    ['an email Google has not verified', 403, SERVER_MESSAGES.googleEmailUnverified, GoogleEmailUnverifiedError],
  ])('given %s, when signed in, then fails with its own error', async (_why, status, message, expected) => {
    // Arrange
    const { client } = accounts(() => answer(status, { errors: [message] }));

    // Act
    const error = await client.signInWithGoogle(googleSignIn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(expected);
  });

  it('given too many attempts, when signed in, then fails with the wait', async () => {
    // Arrange
    const { client } = accounts(() => answer(429, { errors: [] }, { 'Retry-After': '12' }));

    // Act
    const error = await client.signInWithGoogle(googleSignIn).catch((caught: unknown) => caught);

    // Assert
    expect((error as TooManyAttemptsError).retryAfterSeconds).toBe(12);
  });

  it('given sign-in is unavailable (AF-04), when signed in, then fails as unavailable', async () => {
    // Arrange
    const { client } = accounts(() => answer(503, { errors: [SERVER_MESSAGES.signInUnavailable] }));

    // Act
    const error = await client.signInWithGoogle(googleSignIn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteUnavailableError);
  });

  it('given a refusal the contract does not name, when signed in, then it stays a refusal', async () => {
    // Arrange
    const { client } = accounts(() => answer(403, { errors: ['Something else.'] }));

    // Act
    const error = await client.signInWithGoogle(googleSignIn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteRefusedError);
  });
});

describe('AccountsClient owner sign-in', () => {
  it("given the owner's choice, when signed in and the challenge answered, then both carry owner and a User's sign-in does not", async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: { ...session, requiresTwoFactor: false, hasVault: false } }),
    );

    // Act
    await client.signIn({ ...signIn, owner: true });
    await client.verifyTwoFactor({ challengeToken: 'challenge', code: '123456', device, owner: true });
    await client.signIn(signIn);
    await client.verifyTwoFactor({ challengeToken: 'challenge', code: '123456', device });

    // Assert
    expect(bodyOf(requests[0]?.init).owner).toBe(true);
    expect(bodyOf(requests[1]?.init).owner).toBe(true);
    expect('owner' in bodyOf(requests[2]?.init)).toBe(false);
    expect('owner' in bodyOf(requests[3]?.init)).toBe(false);
  });

  it("given the owner's choice, when a reset is asked for, then the email goes with owner", async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: {}, messages: [SERVER_MESSAGES.passwordResetRequested] }),
    );

    // Act
    await client.requestPasswordReset('owner@example.com', { owner: true });

    // Assert
    expect(bodyOf(requests[0]?.init)).toEqual({ email: 'owner@example.com', owner: true });
  });
});

describe('AccountsClient.requestPasswordReset', () => {
  it('given an email, when a reset is asked for, then posts only the email, anonymously', async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: {}, messages: [SERVER_MESSAGES.passwordResetRequested] }),
    );

    // Act
    await client.requestPasswordReset('ada@example.com');

    // Assert
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/password-recovery');
    expect(requests[0]?.init.method).toBe('POST');
    expect(bodyOf(requests[0]?.init)).toEqual({ email: 'ada@example.com' });
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
  });

  it('given a malformed email, when a reset is asked for, then names the email field', async () => {
    // Arrange
    const { client } = accounts(() => answer(400, { errors: [SERVER_MESSAGES.emailInvalid] }));

    // Act
    const error = await client.requestPasswordReset('ada').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(PasswordResetRefusedError);
    expect((error as PasswordResetRefusedError).fields).toEqual({ email: SERVER_MESSAGES.emailInvalid });
  });

  it.each([
    [429, { 'Retry-After': '42' }, TooManyAttemptsError],
    [503, {}, RemoteUnavailableError],
    [400, {}, RemoteRefusedError],
  ])(
    'given a %s, when a reset is asked for, then fails with the matching error (AF-03, AF-04)',
    async (status, headers, expected) => {
      // Arrange
      const { client } = accounts(() => answer(status, { errors: [] }, headers));

      // Act
      const act = client.requestPasswordReset('ada@example.com');

      // Assert
      await expect(act).rejects.toBeInstanceOf(expected);
    },
  );
});

describe('AccountsClient.resetPassword', () => {
  it("given the link's token and a new password, when sent, then posts both, anonymously", async () => {
    // Arrange
    const { client, requests } = accounts(() => answer(200, { data: {}, messages: [SERVER_MESSAGES.passwordChanged] }));

    // Act
    await client.resetPassword('reset-token', 'a brand new password');

    // Assert
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/auth/password-reset');
    expect(bodyOf(requests[0]?.init)).toEqual({ token: 'reset-token', newPassword: 'a brand new password' });
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
  });

  it('given a link that no longer works, when sent, then fails as such (AF-01)', async () => {
    // Arrange
    const { client } = accounts(() => answer(400, { errors: [SERVER_MESSAGES.resetLinkUnusable] }));

    // Act
    const act = client.resetPassword('used-token', 'a brand new password');

    // Assert
    await expect(act).rejects.toBeInstanceOf(ResetLinkUnusableError);
  });

  it.each([SERVER_MESSAGES.passwordTooShort, SERVER_MESSAGES.passwordRequired])(
    'given the new password refused with "%s", when sent, then names the password field (AF-02)',
    async (message) => {
      // Arrange
      const { client } = accounts(() => answer(400, { errors: [message] }));

      // Act
      const error = await client.resetPassword('reset-token', 'short').catch((caught: unknown) => caught);

      // Assert
      expect(error).toBeInstanceOf(PasswordResetRefusedError);
      expect((error as PasswordResetRefusedError).fields).toEqual({ password: message });
    },
  );

  it.each([
    [429, { 'Retry-After': '9' }, TooManyAttemptsError],
    [503, {}, RemoteUnavailableError],
    [400, {}, RemoteRefusedError],
  ])('given a %s, when sent, then fails with the matching error (AF-03, AF-04)', async (status, headers, expected) => {
    // Arrange
    const { client } = accounts(() => answer(status, { errors: ['Something else.'] }, headers));

    // Act
    const act = client.resetPassword('reset-token', 'a brand new password');

    // Assert
    await expect(act).rejects.toBeInstanceOf(expected);
  });
});

describe('AccountsClient.renewSession', () => {
  it('given a renewal token, when the session is renewed, then posts it anonymously and answers the new session', async () => {
    // Arrange
    const { client, requests } = accounts(() =>
      answer(200, { data: { ...session, accessToken: 'new-access' }, messages: [SERVER_MESSAGES.sessionRenewed] }),
    );

    // Act
    const renewed = await client.renewSession('renewal-token');

    // Assert
    expect(renewed).toEqual({ ...session, accessToken: 'new-access' });
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/sessions/renew');
    expect(requests[0]?.init.method).toBe('POST');
    expect(bodyOf(requests[0]?.init)).toEqual({ renewalToken: 'renewal-token' });
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
  });

  it('given the session has ended, when renewed, then fails as such (AF-01, AF-02)', async () => {
    // Arrange
    const { client } = accounts(() => answer(401, { errors: [SERVER_MESSAGES.sessionEnded] }));

    // Act
    const act = client.renewSession('used-token');

    // Assert
    await expect(act).rejects.toBeInstanceOf(SessionEndedError);
  });

  it('given Heimdall unavailable, when renewed, then fails as unavailable (AF-03)', async () => {
    // Arrange
    const { client } = accounts(() => answer(503, { errors: [SERVER_MESSAGES.renewalUnavailable] }));

    // Act
    const act = client.renewSession('renewal-token');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it("given too many renewals, when renewed, then fails for too many attempts with the server's wait (NFR-08)", async () => {
    // Arrange
    const { client } = accounts(() =>
      answer(429, { errors: [SERVER_MESSAGES.tooManyAttempts] }, { 'Retry-After': '42' }),
    );

    // Act
    const error = await client.renewSession('renewal-token').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(TooManyAttemptsError);
    expect((error as TooManyAttemptsError).retryAfterSeconds).toBe(42);
  });

  it('given an answer missing the new renewal token, when renewed, then fails as a bad response', async () => {
    // Arrange
    const { client } = accounts(() => answer(200, { data: { ...session, renewalToken: '' } }));

    // Act
    const act = client.renewSession('renewal-token');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given another refusal, when renewed, then it is passed on as it is', async () => {
    // Arrange
    const { client } = accounts(() => answer(413, { errors: ['The request is too large.'] }));

    // Act
    const act = client.renewSession('renewal-token');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteRefusedError);
  });
});

describe('AccountsClient.signOut', () => {
  function signedIn(response: () => Response) {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, init });
      return Promise.resolve(response());
    };
    const server = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      fetch,
      accessToken: () => Promise.resolve('access-token'),
    });
    return { client: new AccountsClient(server), requests };
  }

  it('given a signed-in device, when it signs out, then deletes its current session with its access token (UC-06 step 2)', async () => {
    // Arrange
    const { client, requests } = signedIn(() => answer(200, { messages: [SERVER_MESSAGES.signedOut] }));

    // Act
    await client.signOut();

    // Assert
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/sessions/current');
    expect(requests[0]?.init.method).toBe('DELETE');
    expect(requests[0]?.init.body).toBeNull();
    expect(new Headers(requests[0]?.init.headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('given the session has already ended, when it signs out, then fails as a refused session', async () => {
    // Arrange
    const { client } = signedIn(() => answer(401, { errors: [] }));

    // Act
    const act = client.signOut();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnauthorizedError);
  });

  it('given the server cannot end it now, when it signs out, then fails as unavailable', async () => {
    // Arrange
    const { client } = signedIn(() => answer(503, { errors: [SERVER_MESSAGES.signOutUnavailable] }));

    // Act
    const act = client.signOut();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});

describe('AccountsClient.account', () => {
  function signedIn(responses: (() => Response)[], renewed: string | null = null) {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, init });
      const next = responses.shift();
      return Promise.resolve(next === undefined ? answer(500, {}) : next());
    };
    const server = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      fetch,
      accessToken: () => Promise.resolve('access-token'),
      renewAccessToken: () => Promise.resolve(renewed),
    });
    return { client: new AccountsClient(server), requests };
  }

  const details = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    createdAt: '2026-12-01T09:30:00+00:00',
    plan: null,
    storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
  };

  it('given a signed-in device, when it reads the account, then gets it with its access token (UC-07 step 2)', async () => {
    // Arrange
    const { client, requests } = signedIn([
      () => answer(200, { data: details, messages: [SERVER_MESSAGES.accountRead] }),
    ]);

    // Act
    const account = await client.account();

    // Assert
    expect(account).toEqual(details);
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/accounts/me');
    expect(requests[0]?.init.method).toBe('GET');
    expect(new Headers(requests[0]?.init.headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('given an access token the server rejects, when the account is read, then the session is renewed and the read retried (AF-02)', async () => {
    // Arrange
    const { client, requests } = signedIn(
      [() => answer(401, { errors: [] }), () => answer(200, { data: details })],
      'renewed-access-token',
    );

    // Act
    const account = await client.account();

    // Assert
    expect(account).toEqual(details);
    expect(requests).toHaveLength(2);
    expect(new Headers(requests[1]?.init.headers).get('Authorization')).toBe('Bearer renewed-access-token');
  });

  it('given an agent device, when it reads the account, then is refused naming the rule', async () => {
    // Arrange
    const { client } = signedIn([() => answer(403, { errors: [SERVER_MESSAGES.agentDeviceRefused] })]);

    // Act
    const act = client.account();

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given the server cannot be reached, when the account is read, then fails as unavailable (AF-01)', async () => {
    // Arrange
    const { client } = signedIn([() => answer(503, {})]);

    // Act
    const act = client.account();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it("given another refusal, when the account is read, then it stays the server client's refusal", async () => {
    // Arrange
    const { client } = signedIn([() => answer(404, { errors: [SERVER_MESSAGES.accountNotFound] })]);

    // Act
    const act = client.account();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteRefusedError);
  });
});

describe('AccountsClient.closeAccount', () => {
  function signedIn(responses: (() => Response)[]) {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, init });
      const next = responses.shift();
      return Promise.resolve(next === undefined ? answer(500, {}) : next());
    };
    const server = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      fetch,
      accessToken: () => Promise.resolve('access-token'),
      renewAccessToken: () => Promise.resolve(null),
    });
    return { client: new AccountsClient(server), requests };
  }

  const closed = () =>
    answer(200, { data: { closed: true, requiresTwoFactor: false }, messages: [SERVER_MESSAGES.accountClosed] });

  it('given the password, when the account is closed, then it is sent once with the access token to DELETE the account (UC-08 steps 2-4)', async () => {
    // Arrange
    const { client, requests } = signedIn([closed]);

    // Act
    const result = await client.closeAccount({ password: 'correct horse battery' });

    // Assert
    expect(result).toEqual({ kind: 'closed' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/accounts/me');
    expect(requests[0]?.init.method).toBe('DELETE');
    expect(new Headers(requests[0]?.init.headers).get('Authorization')).toBe('Bearer access-token');
    expect(bodyOf(requests[0]?.init)).toEqual({ password: 'correct horse battery' });
  });

  it('given an identity with two-factor authentication, when its password is given, then the challenge is answered with its methods', async () => {
    // Arrange
    const { client } = signedIn([
      () =>
        answer(200, {
          data: {
            closed: false,
            requiresTwoFactor: true,
            challengeToken: 'challenge',
            twoFactorMethods: ['Email', 'Sms'],
          },
          messages: [SERVER_MESSAGES.closeTwoFactorRequired],
        }),
    ]);

    // Act
    const result = await client.closeAccount({ password: 'correct horse battery' });

    // Assert
    expect(result).toEqual({ kind: 'challenge', challengeToken: 'challenge', methods: ['Email'] });
  });

  it.each([
    [
      { challengeToken: 'challenge', code: '246810' },
      { challengeToken: 'challenge', code: '246810', recoveryCode: null },
    ],
    [
      { challengeToken: 'challenge', recoveryCode: 'ABCD-1234' },
      { challengeToken: 'challenge', code: null, recoveryCode: 'ABCD-1234' },
    ],
    [
      { idToken: 'google-id-token', nonce: 'nonce' },
      { idToken: 'google-id-token', nonce: 'nonce' },
    ],
  ])(
    'given the re-authentication %j, when the account is closed, then the body carries only it',
    async (reauth, body) => {
      // Arrange
      const { client, requests } = signedIn([closed]);

      // Act
      const result = await client.closeAccount(reauth);

      // Assert
      expect(result).toEqual({ kind: 'closed' });
      expect(bodyOf(requests[0]?.init)).toEqual(body);
    },
  );

  it.each([
    [SERVER_MESSAGES.closePasswordWrong, 'password-wrong'],
    [SERVER_MESSAGES.closeCodeWrong, 'code-wrong'],
    [SERVER_MESSAGES.closeChallengeExpired, 'challenge-expired'],
    [SERVER_MESSAGES.closeGoogleFailed, 'google-failed'],
    [SERVER_MESSAGES.closeWrongIdentity, 'wrong-identity'],
  ])(
    'given the server refuses the re-authentication with %j, when the account is closed, then it fails as %s, never as a refused session (AF-01)',
    async (message, reason) => {
      // Arrange
      const { client, requests } = signedIn([() => answer(403, { errors: [message] })]);

      // Act
      const act = client.closeAccount({ password: 'wrong' });

      // Assert
      await expect(act).rejects.toEqual(new ReauthenticationFailedError(reason as never, message));
      await expect(act).rejects.toMatchObject({ reason, message });
      expect(requests).toHaveLength(1);
    },
  );

  it.each([
    [SERVER_MESSAGES.reauthenticationRequired, 'required'],
    [SERVER_MESSAGES.closeCodeRequired, 'code-required'],
  ])('given the server asks for %j, when the account is closed, then it fails as %s', async (message, reason) => {
    // Arrange
    const { client } = signedIn([() => answer(400, { errors: [message] })]);

    // Act
    const act = client.closeAccount({ challengeToken: 'challenge' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'reauthentication-failed', reason, message });
  });

  it('given an agent device, when it closes the account, then it is refused naming the rule', async () => {
    // Arrange
    const { client } = signedIn([() => answer(403, { errors: [SERVER_MESSAGES.agentDeviceCannotClose] })]);

    // Act
    const act = client.closeAccount({ password: 'correct horse battery' });

    // Assert
    await expect(act).rejects.toEqual(new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotClose));
  });

  it('given an account whose email the server does not know yet, when its password is given, then it asks to sign in again', async () => {
    // Arrange
    const { client } = signedIn([() => answer(409, { errors: [SERVER_MESSAGES.closeEmailUnknown] })]);

    // Act
    const act = client.closeAccount({ password: 'correct horse battery' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AccountEmailUnknownError);
  });

  it('given too many attempts, when the account is closed, then it fails with the wait the server gave', async () => {
    // Arrange
    const { client } = signedIn([
      () => answer(429, { errors: [SERVER_MESSAGES.tooManyAttempts] }, { 'Retry-After': '120' }),
    ]);

    // Act
    const act = client.closeAccount({ password: 'correct horse battery' });

    // Assert
    await expect(act).rejects.toEqual(new TooManyAttemptsError(120));
  });

  it('given Heimdall unavailable, when the account is closed, then it fails as unavailable (AF-03)', async () => {
    // Arrange
    const { client } = signedIn([() => answer(503, { errors: [SERVER_MESSAGES.closeUnavailable] })]);

    // Act
    const act = client.closeAccount({ password: 'correct horse battery' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('given an answer without whether the account closed, when the account is closed, then the answer is bad', async () => {
    // Arrange
    const { client } = signedIn([() => answer(200, { data: { requiresTwoFactor: false } })]);

    // Act
    const act = client.closeAccount({ password: 'correct horse battery' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
  });
});
