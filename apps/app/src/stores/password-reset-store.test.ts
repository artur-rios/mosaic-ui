import {
  PasswordResetRefusedError,
  RemoteUnavailableError,
  ResetLinkUnusableError,
  TooManyAttemptsError,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createPasswordResetStore, type PasswordResetStoreOptions } from './password-reset-store';

const TOKEN = 'Zk3qT9vLm2Xp8RwB4nC7yH1sD6fJ0gK5aE2uV9iO3tQ8rW1z';

function setup(overrides: Partial<PasswordResetStoreOptions> = {}) {
  const requestPasswordReset = vi.fn<(email: string, options?: { owner?: boolean }) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const resetPassword = vi.fn<(token: string, newPassword: string) => Promise<void>>(() => Promise.resolve());
  const store = createPasswordResetStore({
    accounts: () => ({ requestPasswordReset, resetPassword }),
    ...overrides,
  });
  return { store, requestPasswordReset, resetPassword };
}

describe('password-reset store: asking for a link (steps 1–2)', () => {
  it('given no server, when made, then says there is no server for either step', () => {
    // Act
    const { store } = setup({ accounts: null });

    // Assert
    expect(store.getState().recovery).toEqual({ state: 'no-server' });
    expect(store.getState().reset).toEqual({ state: 'no-server' });
  });

  it('given a server, when made, then asks for the email', () => {
    // Act
    const { store } = setup();

    // Assert
    expect(store.getState().recovery).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem: null });
  });

  it('given an email, when a link is asked for, then the server is asked with it trimmed and the answer is that one may be on its way', async () => {
    // Arrange
    const { store, requestPasswordReset } = setup();

    // Act
    await store.getState().request(' ada@example.com ');

    // Assert
    expect(requestPasswordReset).toHaveBeenCalledWith('ada@example.com');
    expect(store.getState().recovery).toEqual({ state: 'requested' });
  });

  it("given the server's owner, when a link is asked for, then the server is told and the answer says so (UC-77)", async () => {
    // Arrange
    const { store, requestPasswordReset } = setup();

    // Act
    await store.getState().request('owner@example.com', { owner: true });

    // Assert
    expect(requestPasswordReset).toHaveBeenCalledWith('owner@example.com', { owner: true });
    expect(store.getState().recovery).toEqual({ state: 'requested', owner: true });
  });

  it('given a request under way, when the link is asked for again, then the server is asked once', async () => {
    // Arrange
    let finish: () => void = () => undefined;
    const requestPasswordReset = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { store } = setup({ accounts: () => ({ requestPasswordReset, resetPassword: vi.fn() }) });
    const first = store.getState().request('ada@example.com');

    // Act
    await store.getState().request('ada@example.com');
    finish();
    await first;

    // Assert
    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  });

  it('given a malformed email, when a link is asked for, then the field says why', async () => {
    // Arrange
    const requestPasswordReset = vi.fn(() =>
      Promise.reject(new PasswordResetRefusedError({ email: 'Enter a valid email address.' })),
    );
    const { store } = setup({ accounts: () => ({ requestPasswordReset, resetPassword: vi.fn() }) });

    // Act
    await store.getState().request('ada');

    // Assert
    expect(store.getState().recovery).toEqual({
      state: 'form',
      submitting: false,
      fieldErrors: { email: 'Enter a valid email address.' },
      problem: null,
    });
  });

  it.each([
    [new TooManyAttemptsError(30), { kind: 'too-many-attempts', retryAfterSeconds: 30 }],
    [new RemoteUnavailableError(), { kind: 'unavailable' }],
    [new Error('anything else'), { kind: 'unavailable' }],
  ])(
    'given the server refusing with %s, when a link is asked for, then says so (AF-03, AF-04)',
    async (error, problem) => {
      // Arrange
      const requestPasswordReset = vi.fn(() => Promise.reject(error));
      const { store } = setup({ accounts: () => ({ requestPasswordReset, resetPassword: vi.fn() }) });

      // Act
      await store.getState().request('ada@example.com');

      // Assert
      expect(store.getState().recovery).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem });
    },
  );

  it('given a link already asked for, when the form is opened again, then it asks for the email afresh', async () => {
    // Arrange
    const { store } = setup();
    await store.getState().request('ada@example.com');

    // Act
    store.getState().openRecovery();

    // Assert
    expect(store.getState().recovery).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem: null });
  });

  it('given no server, when a link is asked for or the form opened, then nothing is sent and nothing changes', async () => {
    // Arrange
    const { store } = setup({ accounts: null });

    // Act
    store.getState().openRecovery();
    await store.getState().request('ada@example.com');

    // Assert
    expect(store.getState().recovery).toEqual({ state: 'no-server' });
  });
});

describe('password-reset store: the new password (steps 3–5)', () => {
  it('given the link with its token, when opened, then asks for the new password', () => {
    // Arrange
    const { store } = setup();

    // Act
    store.getState().openLink(TOKEN);

    // Assert
    expect(store.getState().reset).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem: null });
  });

  it.each([null, '', '   '])(
    'given a link without a token (%o), when opened, then says the link no longer works',
    (token) => {
      // Arrange
      const { store } = setup();

      // Act
      store.getState().openLink(token);

      // Assert
      expect(store.getState().reset).toEqual({ state: 'link-unusable' });
    },
  );

  it("given a new password, when set, then the link's token and the password go to the server and the password has changed", async () => {
    // Arrange
    const { store, resetPassword } = setup();
    store.getState().openLink(` ${TOKEN} `);

    // Act
    await store.getState().submit('a brand new password');

    // Assert
    expect(resetPassword).toHaveBeenCalledWith(TOKEN, 'a brand new password');
    expect(store.getState().reset).toEqual({ state: 'changed' });
  });

  it('given the password changed, when set again, then nothing more is sent', async () => {
    // Arrange
    const { store, resetPassword } = setup();
    store.getState().openLink(TOKEN);
    await store.getState().submit('a brand new password');

    // Act
    await store.getState().submit('another password');

    // Assert
    expect(resetPassword).toHaveBeenCalledTimes(1);
  });

  it('given a link the server no longer accepts, when the password is set, then says the link no longer works (AF-01)', async () => {
    // Arrange
    const resetPassword = vi.fn(() => Promise.reject(new ResetLinkUnusableError()));
    const { store } = setup({ accounts: () => ({ requestPasswordReset: vi.fn(), resetPassword }) });
    store.getState().openLink(TOKEN);

    // Act
    await store.getState().submit('a brand new password');

    // Assert
    expect(store.getState().reset).toEqual({ state: 'link-unusable' });
  });

  it('given a new password below the rules, when set, then the field says why and the link still works (AF-02)', async () => {
    // Arrange
    const resetPassword = vi.fn(() =>
      Promise.reject(new PasswordResetRefusedError({ password: 'Your password needs at least 8 characters.' })),
    );
    const { store } = setup({ accounts: () => ({ requestPasswordReset: vi.fn(), resetPassword }) });
    store.getState().openLink(TOKEN);

    // Act
    await store.getState().submit('short');

    // Assert
    expect(store.getState().reset).toEqual({
      state: 'form',
      submitting: false,
      fieldErrors: { password: 'Your password needs at least 8 characters.' },
      problem: null,
    });
  });

  it.each([
    [new TooManyAttemptsError(12), { kind: 'too-many-attempts', retryAfterSeconds: 12 }],
    [new RemoteUnavailableError(), { kind: 'unavailable' }],
  ])(
    'given the server refusing with %s, when the password is set, then says so (AF-03, AF-04)',
    async (error, problem) => {
      // Arrange
      const resetPassword = vi.fn(() => Promise.reject(error));
      const { store } = setup({ accounts: () => ({ requestPasswordReset: vi.fn(), resetPassword }) });
      store.getState().openLink(TOKEN);

      // Act
      await store.getState().submit('a brand new password');

      // Assert
      expect(store.getState().reset).toEqual({ state: 'form', submitting: false, fieldErrors: {}, problem });
    },
  );

  it('given a setting under way, when submitted again, then the server is asked once', async () => {
    // Arrange
    let finish: () => void = () => undefined;
    const resetPassword = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { store } = setup({ accounts: () => ({ requestPasswordReset: vi.fn(), resetPassword }) });
    store.getState().openLink(TOKEN);
    const first = store.getState().submit('a brand new password');

    // Act
    expect(store.getState().reset).toMatchObject({ state: 'form', submitting: true });
    await store.getState().submit('a brand new password');
    finish();
    await first;

    // Assert
    expect(resetPassword).toHaveBeenCalledTimes(1);
  });

  it('given no link opened, when a password is set, then nothing is sent', async () => {
    // Arrange
    const { store, resetPassword } = setup();

    // Act
    await store.getState().submit('a brand new password');

    // Assert
    expect(resetPassword).not.toHaveBeenCalled();
  });

  it('given no server, when the link is opened, then still says there is no server', () => {
    // Arrange
    const { store } = setup({ accounts: null });

    // Act
    store.getState().openLink(TOKEN);

    // Assert
    expect(store.getState().reset).toEqual({ state: 'no-server' });
  });
});
