import {
  PasswordResetRefusedError,
  RemoteUnavailableError,
  ResetLinkUnusableError,
  TooManyAttemptsError,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { Terminal } from '../platform/terminal';
import type { PasswordResetAccounts } from '../services';
import { createFakeServices } from '../testing';
import {
  forgotPassword,
  formatForgotPassword,
  formatResetPassword,
  resetPassword,
  tokenFrom,
  type ForgotPasswordOptions,
  type ResetPasswordOptions,
} from './password-reset';

const TOKEN = 'Zk3qT9vLm2Xp8RwB4nC7yH1sD6fJ0gK5aE2uV9iO3tQ8rW1z';
const LINK = `https://mosaic.example.net/reset-password?token=${TOKEN}`;
const NEW_PASSWORD = 'a brand new password';

function fakeTerminal(interactive: boolean, answers: string[] = [], stdin = '') {
  const asked: { question: string; hidden: boolean }[] = [];
  const terminal: Terminal = {
    interactive,
    ask: (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(answers.shift() ?? '');
    },
    readStdin: vi.fn(() => Promise.resolve(stdin)),
  };
  return { terminal, asked };
}

interface Setup {
  interactive?: boolean;
  answers?: string[];
  stdin?: string;
  accounts?: Partial<PasswordResetAccounts>;
  server?: boolean;
}

function setup({ interactive = false, answers = [], stdin = '', accounts = {}, server = true }: Setup = {}) {
  const { terminal, asked } = fakeTerminal(interactive, answers, stdin);
  const fake = {
    requestPasswordReset: vi.fn<(email: string, options?: { owner?: boolean }) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    resetPassword: vi.fn<(token: string, newPassword: string) => Promise<void>>(() => Promise.resolve()),
  };
  const services = createFakeServices({
    terminal,
    passwordReset: server ? () => ({ ...fake, ...accounts }) : null,
  });
  return { services, fake, asked, terminal };
}

const forgot = (options: Partial<ForgotPasswordOptions> = {}): ForgotPasswordOptions => ({ input: true, ...options });
const reset = (options: Partial<ResetPasswordOptions> = {}): ResetPasswordOptions => ({ input: true, ...options });

describe('mosaic forgot-password (UC-04 steps 1–2)', () => {
  it('given --email, when run, then asks the server for a link and reports only that it asked', async () => {
    // Arrange
    const { services, fake } = setup();

    // Act
    const report = await forgotPassword(services, forgot({ email: ' ada@example.com ' }));

    // Assert
    expect(fake.requestPasswordReset).toHaveBeenCalledWith('ada@example.com');
    expect(report).toEqual({ requested: true });
  });

  it("given --owner, when run, then asks for the owner's link and says Heimdall emails it to its own page (UC-77)", async () => {
    // Arrange
    const { services, fake } = setup();

    // Act
    const report = await forgotPassword(services, forgot({ email: 'owner@example.com', owner: true }));

    // Assert
    expect(fake.requestPasswordReset).toHaveBeenCalledWith('owner@example.com', { owner: true });
    expect(report).toEqual({ requested: true, owner: true });
    expect(formatForgotPassword(report)).toBe(
      "If this is the owner's email, Heimdall is emailing a link to its own page: set the new password there. The vault passphrase does not change.",
    );
  });

  it('given a terminal and no --email, when run, then asks for the email', async () => {
    // Arrange
    const { services, fake, asked } = setup({ interactive: true, answers: ['ada@example.com'] });

    // Act
    await forgotPassword(services, forgot());

    // Assert
    expect(asked).toEqual([{ question: 'Email: ', hidden: false }]);
    expect(fake.requestPasswordReset).toHaveBeenCalledWith('ada@example.com');
  });

  it.each([
    ['--no-input', { interactive: true, options: forgot({ input: false }) }],
    ['no terminal', { interactive: false, options: forgot() }],
  ])('given %s and no --email, when run, then fails naming --email without asking (FR-CL-10)', async (_why, given) => {
    // Arrange
    const { services, fake, asked } = setup({ interactive: given.interactive });

    // Act
    const act = forgotPassword(services, given.options);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage', message: 'The email is missing: pass --email.' });
    expect(asked).toEqual([]);
    expect(fake.requestPasswordReset).not.toHaveBeenCalled();
  });

  it('given no server, when run, then fails naming the setting', async () => {
    // Arrange
    const { services } = setup({ server: false });

    // Act
    const act = forgotPassword(services, forgot({ email: 'ada@example.com' }));

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given a malformed email, when run, then fails with the field refused', async () => {
    // Arrange
    const { services } = setup({
      accounts: {
        requestPasswordReset: () =>
          Promise.reject(new PasswordResetRefusedError({ email: 'Enter a valid email address.' })),
      },
    });

    // Act
    const act = forgotPassword(services, forgot({ email: 'ada' }));

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'password-reset-refused',
      message: 'Enter a valid email address.',
    });
  });

  it.each([new TooManyAttemptsError(30), new RemoteUnavailableError()])(
    'given the server refusing with %s, when run, then the error reaches the output (AF-03, AF-04)',
    async (error) => {
      // Arrange
      const { services } = setup({ accounts: { requestPasswordReset: () => Promise.reject(error) } });

      // Act
      const act = forgotPassword(services, forgot({ email: 'ada@example.com' }));

      // Assert
      await expect(act).rejects.toBe(error);
    },
  );

  it('given the report, when formatted, then says a link may be on its way and where to use it', () => {
    // Act
    const text = formatForgotPassword();

    // Assert
    expect(text).toBe(
      'If this email has a Mosaic account, a link to reset its password is on its way.\n' +
        'Open it in a browser, or pass it to mosaic reset-password --token.',
    );
  });
});

describe('mosaic reset-password (UC-04 steps 3–5)', () => {
  it.each([TOKEN, LINK, ` ${LINK} `, `mosaic://reset-password?token=${TOKEN}`])(
    'given --token %s and the password on standard input, when run, then sets it with the token and says the passphrase did not change',
    async (given) => {
      // Arrange
      const { services, fake } = setup({ stdin: `${NEW_PASSWORD}\n` });

      // Act
      const report = await resetPassword(services, reset({ token: given, passwordStdin: true }));

      // Assert
      expect(fake.resetPassword).toHaveBeenCalledWith(TOKEN, NEW_PASSWORD);
      expect(report).toEqual({ passwordChanged: true, vaultPassphraseChanged: false });
    },
  );

  it('given a terminal, when run without options, then asks for the link and for the new password twice, hidden', async () => {
    // Arrange
    const { services, fake, asked } = setup({ interactive: true, answers: [LINK, NEW_PASSWORD, NEW_PASSWORD] });

    // Act
    await resetPassword(services, reset());

    // Assert
    expect(asked).toEqual([
      { question: 'Reset link or token from the email: ', hidden: false },
      { question: 'New password: ', hidden: true },
      { question: 'New password again: ', hidden: true },
    ]);
    expect(fake.resetPassword).toHaveBeenCalledWith(TOKEN, NEW_PASSWORD);
  });

  it('given two different passwords typed, when run, then nothing is sent and it says so', async () => {
    // Arrange
    const { services, fake } = setup({ interactive: true, answers: [NEW_PASSWORD, 'a typo of it'] });

    // Act
    const act = resetPassword(services, reset({ token: TOKEN }));

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'passwords-differ' });
    expect(fake.resetPassword).not.toHaveBeenCalled();
  });

  it.each([
    ['--no-input', true, reset({ input: false, passwordStdin: true })],
    ['no terminal', false, reset({ passwordStdin: true })],
  ])('given %s and no --token, when run, then fails naming --token (FR-CL-10)', async (_why, interactive, options) => {
    // Arrange
    const { services, fake } = setup({ interactive, stdin: NEW_PASSWORD });

    // Act
    const act = resetPassword(services, options);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: "The reset link's token is missing: pass --token with the link from the email.",
    });
    expect(fake.resetPassword).not.toHaveBeenCalled();
  });

  it.each([
    ['--no-input', true, reset({ input: false, token: TOKEN })],
    ['no terminal', false, reset({ token: TOKEN })],
  ])(
    'given %s and no password, when run, then fails naming --password-stdin (FR-CL-10)',
    async (_why, interactive, options) => {
      // Arrange
      const { services, fake } = setup({ interactive });

      // Act
      const act = resetPassword(services, options);

      // Assert
      await expect(act).rejects.toMatchObject({
        code: 'usage',
        message: 'The new password is missing: pass it on standard input with --password-stdin.',
      });
      expect(fake.resetPassword).not.toHaveBeenCalled();
    },
  );

  it('given a link without a token, when run, then says the link no longer works without asking the server', async () => {
    // Arrange
    const { services, fake } = setup({ stdin: NEW_PASSWORD });

    // Act
    const act = resetPassword(
      services,
      reset({ token: 'https://mosaic.example.net/reset-password', passwordStdin: true }),
    );

    // Assert
    await expect(act).rejects.toBeInstanceOf(ResetLinkUnusableError);
    expect(fake.resetPassword).not.toHaveBeenCalled();
  });

  it('given a link the server no longer accepts, when run, then says so (AF-01)', async () => {
    // Arrange
    const { services } = setup({
      stdin: NEW_PASSWORD,
      accounts: { resetPassword: () => Promise.reject(new ResetLinkUnusableError()) },
    });

    // Act
    const act = resetPassword(services, reset({ token: TOKEN, passwordStdin: true }));

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'reset-link-unusable',
      message: 'This link no longer works. Ask for a new one.',
    });
  });

  it('given a new password below the rules, when run, then says why (AF-02)', async () => {
    // Arrange
    const { services } = setup({
      stdin: 'short',
      accounts: {
        resetPassword: () =>
          Promise.reject(new PasswordResetRefusedError({ password: 'Your password needs at least 8 characters.' })),
      },
    });

    // Act
    const act = resetPassword(services, reset({ token: TOKEN, passwordStdin: true }));

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'password-reset-refused',
      message: 'Your password needs at least 8 characters.',
    });
  });

  it('given no server, when run, then fails naming the setting', async () => {
    // Arrange
    const { services } = setup({ server: false });

    // Act
    const act = resetPassword(services, reset({ token: TOKEN, passwordStdin: true }));

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given the report, when formatted, then says the vault passphrase did not change and how to sign in', () => {
    // Act
    const text = formatResetPassword();

    // Assert
    expect(text).toBe(
      'Your password has changed. Your vault passphrase has not: unlock your vault with it as before.\n' +
        'Sign in with mosaic sign-in.',
    );
  });
});

describe('tokenFrom', () => {
  it.each([
    [TOKEN, TOKEN],
    [LINK, TOKEN],
    [`https://mosaic.example.net/reset-password?lang=en&token=${TOKEN}`, TOKEN],
    ['https://mosaic.example.net/reset-password?token=a%2Bb', 'a+b'],
  ])('given %s, when read, then answers the token %s', (given, expected) => {
    // Act
    const token = tokenFrom(given);

    // Assert
    expect(token).toBe(expected);
  });
});
