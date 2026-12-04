import {
  AlreadyRegisteredError,
  InvalidServerAddressError,
  InvitationUnusableError,
  RegistrationRefusedError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  TooManyAttemptsError,
  type DeviceSession,
  type Registration,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createRegistrationStore, type RegistrationForm, type RegistrationStoreOptions } from './registration-store';

const CODE = 'ABCD-EFGH-IJKL';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const keys = { encryptionPublicKey: new Uint8Array(32).fill(1), signingPublicKey: new Uint8Array(32).fill(2) };

const form: RegistrationForm = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'correct horse battery',
  privacyNoticeAccepted: true,
};

function setup(overrides: Partial<RegistrationStoreOptions> = {}) {
  const checkInvitation = vi.fn<(code: string) => Promise<boolean>>(() => Promise.resolve(true));
  const register = vi.fn<(registration: Registration) => Promise<DeviceSession>>(() => Promise.resolve(session));
  const saveSession = vi.fn<(session: DeviceSession) => Promise<void>>(() => Promise.resolve());
  const deviceKeys = vi.fn(() => Promise.resolve(keys));
  const store = createRegistrationStore({
    accounts: () => ({ checkInvitation, register }),
    deviceKeys,
    saveSession,
    device: { name: 'Firefox on Linux', platform: 'Web' },
    ...overrides,
  });
  return { store, checkInvitation, register, saveSession, deviceKeys };
}

async function atForm(overrides: Partial<RegistrationStoreOptions> = {}) {
  const parts = setup(overrides);
  await parts.store.getState().check(CODE);
  return parts;
}

describe('registration store: the invitation check', () => {
  it('given a valid code, when checked, then offers the form', async () => {
    // Arrange
    const { store, checkInvitation } = setup();

    // Act
    await store.getState().check(CODE);

    // Assert
    expect(checkInvitation).toHaveBeenCalledWith(CODE);
    expect(store.getState().status).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem: null });
  });

  it('given a code the server says is not valid, when checked, then says the invitation cannot be used (AF-01)', async () => {
    // Arrange
    const { store: invalid } = setup({
      accounts: () => ({ checkInvitation: () => Promise.resolve(false), register: vi.fn() }),
    });

    // Act
    await invalid.getState().check(CODE);

    // Assert
    expect(invalid.getState().status).toEqual({ state: 'invitation-unusable' });
  });

  it.each([null, '', '   '])(
    'given no code (%o), when checked, then the invitation cannot be used without asking the server',
    async (code) => {
      // Arrange
      const { store, checkInvitation } = setup();

      // Act
      await store.getState().check(code);

      // Assert
      expect(store.getState().status).toEqual({ state: 'invitation-unusable' });
      expect(checkInvitation).not.toHaveBeenCalled();
    },
  );

  it('given a code being checked, when asked, then says it is checking', () => {
    // Arrange
    const { store } = setup({
      accounts: () => ({ checkInvitation: () => new Promise<boolean>(() => undefined), register: vi.fn() }),
    });

    // Act
    void store.getState().check(CODE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'checking' });
  });

  it.each([
    ['unavailable', new RemoteUnavailableError()],
    ['timing out', new RemoteTimeoutError()],
    ['refusing the address', new InvalidServerAddressError()],
    ['failing unexpectedly', new Error('boom')],
  ])('given a server %s, when checked, then the check failed and can be tried again (AF-04)', async (_case, error) => {
    // Arrange
    const { store } = setup({
      accounts: () => ({ checkInvitation: () => Promise.reject(error), register: vi.fn() }),
    });

    // Act
    await store.getState().check(CODE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'check-failed', problem: { kind: 'unavailable' } });
  });

  it('given too many attempts, when checked, then asks to wait (AF-05)', async () => {
    // Arrange
    const { store } = setup({
      accounts: () => ({ checkInvitation: () => Promise.reject(new TooManyAttemptsError(42)), register: vi.fn() }),
    });

    // Act
    await store.getState().check(CODE);

    // Assert
    expect(store.getState().status).toEqual({
      state: 'check-failed',
      problem: { kind: 'too-many-attempts', retryAfterSeconds: 42 },
    });
  });

  it('given no server configured, when checked, then says there is no server to register with', async () => {
    // Arrange
    const { store } = setup({ accounts: null });

    // Act
    await store.getState().check(CODE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'no-server' });
  });
});

describe('registration store: registering', () => {
  it('given the form filled in, when submitted, then registers this device with its keys and stores the session', async () => {
    // Arrange
    const { store, register, saveSession } = await atForm();

    // Act
    await store.getState().submit(form);

    // Assert
    expect(register).toHaveBeenCalledWith({
      invitationCode: CODE,
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'correct horse battery',
      device: { name: 'Firefox on Linux', platform: 'Web', client: 'App', ...keys },
    });
    expect(saveSession).toHaveBeenCalledWith(session);
    expect(store.getState().status).toEqual({ state: 'registered' });
  });

  it('given the privacy notice not accepted, when submitted, then nothing is sent (AF-06)', async () => {
    // Arrange
    const { store, register } = await atForm();

    // Act
    await store.getState().submit({ ...form, privacyNoticeAccepted: false });

    // Assert
    expect(register).not.toHaveBeenCalled();
    expect(store.getState().status).toMatchObject({ state: 'form', submitting: false });
  });

  it('given a registration being sent, when asked, then the form is submitting and a second submit sends nothing', async () => {
    // Arrange
    const register = vi.fn(() => new Promise<DeviceSession>(() => undefined));
    const { store } = await atForm({ accounts: () => ({ checkInvitation: () => Promise.resolve(true), register }) });

    // Act
    void store.getState().submit(form);
    await vi.waitFor(() => {
      expect(register).toHaveBeenCalledTimes(1);
    });
    await store.getState().submit(form);

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'form', submitting: true });
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('given no checked invitation, when submitted, then nothing is sent', async () => {
    // Arrange
    const { store, register } = setup();

    // Act
    await store.getState().submit(form);

    // Assert
    expect(register).not.toHaveBeenCalled();
  });

  async function refusedWith(error: Error) {
    const { store } = await atForm({
      accounts: () => ({ checkInvitation: () => Promise.resolve(true), register: () => Promise.reject(error) }),
    });
    await store.getState().submit(form);
    return store.getState().status;
  }

  it('given fields the server refuses, when submitted, then shows each field error and keeps the form (AF-02)', async () => {
    // Act
    const status = await refusedWith(
      new RegistrationRefusedError({ password: 'Your password needs at least 8 characters.' }),
    );

    // Assert
    expect(status).toEqual({
      state: 'form',
      submitting: false,
      fieldErrors: { password: 'Your password needs at least 8 characters.' },
      problem: null,
    });
  });

  it('given an invitation used meanwhile, when submitted, then the invitation cannot be used (AF-01)', async () => {
    // Act
    const status = await refusedWith(new InvitationUnusableError());

    // Assert
    expect(status).toEqual({ state: 'invitation-unusable' });
  });

  it('given an address that already has an account, when submitted, then says to sign in instead (AF-03)', async () => {
    // Act
    const status = await refusedWith(new AlreadyRegisteredError());

    // Assert
    expect(status).toEqual({
      state: 'form',
      submitting: false,
      fieldErrors: {},
      problem: { kind: 'already-registered' },
    });
  });

  it('given registration unavailable, when submitted, then says to try later (AF-04)', async () => {
    // Act
    const status = await refusedWith(new RemoteUnavailableError());

    // Assert
    expect(status).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem: { kind: 'unavailable' } });
  });

  it('given too many attempts, when submitted, then asks to wait as long as the server said (AF-05)', async () => {
    // Act
    const status = await refusedWith(new TooManyAttemptsError(30));

    // Assert
    expect(status).toEqual({
      state: 'form',
      submitting: false,
      fieldErrors: {},
      problem: { kind: 'too-many-attempts', retryAfterSeconds: 30 },
    });
  });

  it('given the session cannot be stored, when submitted, then says registration is unavailable', async () => {
    // Arrange
    const { store } = await atForm({ saveSession: () => Promise.reject(new Error('keychain locked')) });

    // Act
    await store.getState().submit(form);

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'form', problem: { kind: 'unavailable' } });
  });

  it('given a refused attempt, when submitted again, then the earlier errors are cleared while it is sent', async () => {
    // Arrange
    let attempt = 0;
    const register = vi.fn(() =>
      attempt++ === 0
        ? Promise.reject(new RegistrationRefusedError({ name: 'Enter your name.' }))
        : new Promise<DeviceSession>(() => undefined),
    );
    const { store } = await atForm({ accounts: () => ({ checkInvitation: () => Promise.resolve(true), register }) });
    await store.getState().submit(form);

    // Act
    void store.getState().submit(form);

    // Assert
    await vi.waitFor(() => {
      expect(store.getState().status).toEqual({ state: 'form', submitting: true, fieldErrors: {}, problem: null });
    });
  });
});
