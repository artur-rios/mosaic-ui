import {
  AlreadyRegisteredError,
  DeviceSessionStore,
  RegistrationRefusedError,
  type DeviceSession,
  type Registration,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import type { RegisterAccounts } from '../services';
import { createFakeServices } from '../testing';
import { formatRegister, register, type RegisterOptions } from './register';

// UC-01 in the CLI (FR-CL-02): registering with an invitation, its code or link, a name, an email and a password, the
// privacy notice accepted; the invitation checked first (step 2, AF-01), the server's refusals (AF-02, AF-03), and
// every value an option, the password from standard input (FR-CL-10).

const SESSION: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

interface Setup {
  interactive?: boolean;
  answers?: string[];
  stdin?: string;
  valid?: boolean;
  accounts?: Partial<RegisterAccounts>;
}

function setup({ interactive = false, answers = [], stdin = '', valid = true, accounts = {} }: Setup = {}) {
  const storage = new MemorySecureStorage();
  const asked: { question: string; hidden: boolean }[] = [];
  const terminal: Terminal = {
    interactive,
    ask: (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(answers.shift() ?? '');
    },
    readStdin: () => Promise.resolve(stdin),
  };
  const fake = {
    checkInvitation: vi.fn<(code: string) => Promise<boolean>>(() => Promise.resolve(valid)),
    register: vi.fn<(registration: Registration) => Promise<DeviceSession>>(() => Promise.resolve(SESSION)),
  };
  const services = createFakeServices({
    registration: () => ({ ...fake, ...accounts }),
    terminal,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
  });
  const run = (options: Partial<RegisterOptions>) => register(services, { input: true, ...options }, () => undefined);
  return { run, fake, storage, asked };
}

const OPTIONS: Partial<RegisterOptions> = {
  invitation: 'https://mosaic.example.org/invitation?code=INV-123',
  name: 'Ada',
  email: 'ada@example.com',
  passwordStdin: true,
  acceptPrivacyNotice: true,
};

describe('mosaic register (UC-01, FR-CL-02)', () => {
  it('given every value as an option and the password on standard input, when run, then the invitation is checked, the account registered with this CLI as its device, and the session kept', async () => {
    // Arrange
    const { run, fake, storage } = setup({ stdin: 'a long password\n' });

    // Act
    const report = await run({ ...OPTIONS, input: false });

    // Assert
    expect(fake.checkInvitation).toHaveBeenCalledWith('INV-123');
    expect(fake.register.mock.calls[0]?.[0]).toMatchObject({
      invitationCode: 'INV-123',
      name: 'Ada',
      email: 'ada@example.com',
      password: 'a long password',
      device: { client: 'Cli', platform: 'Linux' },
    });
    expect(report).toEqual({ accountId: 'account', deviceId: 'device', hasVault: false });
    expect(await new DeviceSessionStore(storage).load()).toEqual(SESSION);
    expect(formatRegister(report)).toBe(
      'Registered: this device is device in account account.\nThis account has no vault yet: create it in the Mosaic app, then join it from here with `mosaic vault unlock`.',
    );
  });

  it('given a terminal and no options, when run, then it asks for the invitation, the name, the email, the password twice without echo, and the privacy notice', async () => {
    // Arrange
    const { run, fake, asked } = setup({
      interactive: true,
      answers: ['INV-123', 'Ada', 'ada@example.com', 'a long password', 'a long password', 'y'],
    });

    // Act
    await run({});

    // Assert
    expect(asked.map((each) => [each.question.split('\n').at(-1), each.hidden])).toEqual([
      ['Invitation code or link: ', false],
      ['Name: ', false],
      ['Email: ', false],
      ['Password: ', true],
      ['Repeat the password: ', true],
      ['Do you accept the privacy notice? [y/N] ', false],
    ]);
    expect(fake.register).toHaveBeenCalledTimes(1);
  });

  it('given two passwords that differ at a terminal, when run, then nothing is registered', async () => {
    // Arrange
    const { run, fake } = setup({ interactive: true, answers: ['INV-123', 'Ada', 'ada@example.com', 'one', 'two'] });

    // Act
    const act = run({});

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage' });
    expect(fake.register).not.toHaveBeenCalled();
  });

  it.each([
    ['--invitation', { invitation: undefined }],
    ['--name', { name: undefined }],
    ['--email', { email: undefined }],
    ['--password-stdin', { passwordStdin: undefined }],
    ['--accept-privacy-notice', { acceptPrivacyNotice: undefined }],
  ])(
    'given no %s with --no-input, when run, then it fails naming it, exit 2, and nothing is sent',
    async (named, without) => {
      // Arrange
      const { run, fake } = setup({ stdin: 'a long password\n' });

      // Act
      const error: unknown = await run({ ...OPTIONS, ...without, input: false }).catch((caught: unknown) => caught);

      // Assert
      expect(error).toMatchObject({ code: 'usage', message: expect.stringContaining(named) as string });
      expect(exitCodeFor('usage')).toBe(2);
      expect(fake.register).not.toHaveBeenCalled();
    },
  );

  it('given an invitation that cannot be used, when run, then it says so before asking anything else (AF-01), exit 8', async () => {
    // Arrange
    const { run, fake, asked } = setup({ interactive: true, answers: ['INV-123'], valid: false });

    // Act
    const error: unknown = await run({}).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ code: 'invitation-unusable' });
    expect(exitCodeFor('invitation-unusable')).toBe(8);
    expect(asked).toHaveLength(1);
    expect(fake.register).not.toHaveBeenCalled();
  });

  it.each<[() => Error, string, string]>([
    [
      () => new RegistrationRefusedError({ password: 'The password needs at least 12 characters.' }),
      'registration-refused',
      'The password needs at least 12 characters.',
    ],
    [() => new AlreadyRegisteredError(), 'already-registered', 'Sign in instead.'],
  ])(
    'given the server refusing (%s), when run, then it fails saying why, exit 8, and keeps no session (AF-02, AF-03)',
    async (refusal, code, said) => {
      // Arrange
      const { run, storage } = setup({ stdin: 'pw\n', accounts: { register: () => Promise.reject(refusal()) } });

      // Act
      const error: unknown = await run({ ...OPTIONS, input: false }).catch((caught: unknown) => caught);

      // Assert
      expect(error).toMatchObject({ code, message: expect.stringContaining(said) as string });
      expect(exitCodeFor(code)).toBe(8);
      expect(await new DeviceSessionStore(storage).load()).toBeNull();
    },
  );

  it('given a CLI with no server, when run, then it fails naming the setting', async () => {
    // Arrange
    const services = createFakeServices({ registration: null });

    // Act
    const act = register(services, { ...OPTIONS, input: false }, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });
});
