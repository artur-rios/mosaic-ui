import { AmbiguousIdError, MosaicError, NotAvailableYetError, RemoteUnavailableError } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { EXIT_CODES, Output, UsageError, describeError, exitCodeFor } from './output';

function capture(json: boolean) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const output = new Output({ stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) }, json);
  return { output, stdout, stderr };
}

describe('Output', () => {
  it('given JSON mode, when a result is written, then prints it as one JSON line on stdout', () => {
    // Arrange
    const { output, stdout, stderr } = capture(true);

    // Act
    output.result({ version: '0.1.0' }, () => 'text');

    // Assert
    expect(stdout).toEqual(['{"version":"0.1.0"}\n']);
    expect(stderr).toEqual([]);
  });

  it('given text mode, when a result is written, then prints its text on stdout', () => {
    // Arrange
    const { output, stdout } = capture(false);

    // Act
    output.result({ version: '0.1.0' }, (value) => `mosaic ${value.version}`);

    // Assert
    expect(stdout).toEqual(['mosaic 0.1.0\n']);
  });

  it('given JSON mode, when an error is written, then prints the error object on stderr and answers its exit code', () => {
    // Arrange
    const { output, stdout, stderr } = capture(true);

    // Act
    const exitCode = output.error(new NotAvailableYetError('Syncing through Dropbox', 'UC-57'));

    // Assert
    expect(exitCode).toBe(EXIT_CODES.notAvailableYet);
    expect(stdout).toEqual([]);
    expect(stderr.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        error: {
          code: 'not-available-yet',
          message: 'Syncing through Dropbox is not available yet: it comes with UC-57.',
        },
      },
    ]);
  });

  it('given text mode, when an error is written, then prints its message on stderr', () => {
    // Arrange
    const { output, stderr } = capture(false);

    // Act
    const exitCode = output.error(new RemoteUnavailableError());

    // Assert
    expect(exitCode).toBe(EXIT_CODES.remoteUnreachable);
    expect(stderr).toEqual(['error: The remote cannot be reached.\n']);
  });

  it('given each mode, when a warning is written, then prints it on stderr in that mode', () => {
    // Arrange
    const json = capture(true);
    const text = capture(false);

    // Act
    json.output.warning('key-file', 'Keys are in a key file.');
    text.output.warning('key-file', 'Keys are in a key file.');

    // Assert
    expect(json.stderr).toEqual(['{"warning":{"code":"key-file","message":"Keys are in a key file."}}\n']);
    expect(text.stderr).toEqual(['warning: Keys are in a key file.\n']);
  });

  it('given each mode, when a notification is written, then prints it on stderr in that mode', () => {
    // Arrange
    const json = capture(true);
    const text = capture(false);

    // Act
    json.output.notification({ title: 'Focus session finished', body: 'Take a break.' });
    text.output.notification({ title: 'Focus session finished', body: 'Take a break.' });
    text.output.notification({ title: 'Synced' });

    // Assert
    expect(json.stderr).toEqual(['{"notification":{"title":"Focus session finished","body":"Take a break."}}\n']);
    expect(text.stderr).toEqual(['Focus session finished: Take a break.\n', 'Synced\n']);
  });
});

describe('Output with an ambiguous id (FR-CL-05, UC-70 AF-03)', () => {
  const ambiguous = new AmbiguousIdError(
    'task-ambiguous',
    '2 tasks have an id starting with “abcd0000”: give more of it.',
    [
      { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'task', title: 'Paint' },
      { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'issue', title: 'Fix the login' },
    ],
  );

  it('given JSON mode, when the error is written, then the error object lists the matches and the status is a usage one', () => {
    // Arrange
    const { output, stderr } = capture(true);

    // Act
    const exit = output.error(ambiguous);

    // Assert
    expect(exit).toBe(EXIT_CODES.usage);
    expect(JSON.parse(stderr.join(''))).toEqual({
      error: {
        code: 'task-ambiguous',
        message: '2 tasks have an id starting with “abcd0000”: give more of it.',
        matches: [
          { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'task', title: 'Paint' },
          { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'issue', title: 'Fix the login' },
        ],
      },
    });
  });

  it('given text mode, when the error is written, then each match follows on a line of its own', () => {
    // Arrange
    const { output, stderr } = capture(false);

    // Act
    output.error(ambiguous);

    // Assert
    expect(stderr.join('')).toBe(
      [
        'error: 2 tasks have an id starting with “abcd0000”: give more of it.',
        '  abcd0000-0001-4000-8000-000000000000  task   Paint',
        '  abcd0000-0002-4000-8000-000000000000  issue  Fix the login',
        '',
      ].join('\n'),
    );
  });

  it('given a prefix too short, when its exit status is asked for, then it is a usage error', () => {
    // Act & Assert
    expect(exitCodeFor('id-prefix-too-short')).toBe(EXIT_CODES.usage);
    expect(exitCodeFor('trash-entry-ambiguous')).toBe(EXIT_CODES.usage);
    expect(exitCodeFor('entry-ambiguous')).toBe(EXIT_CODES.usage);
  });
});

describe('Output for a read (FR-CL-09, UC-70 AF-05)', () => {
  it.each([
    ['projects-out-of-date', true],
    ['notes-out-of-date', true],
    ['sync-failing', true],
    ['sync-delayed', true],
    ['key-file', false],
  ])('given the warning %s, when a read answers in JSON, then outOfDate is %s', (code, outOfDate) => {
    // Arrange
    const { output, stdout } = capture(true);
    output.reading = true;

    // Act
    output.warning(code, 'Something.');
    output.result({ tasks: [] }, () => 'text');

    // Assert
    expect(JSON.parse(stdout.join(''))).toEqual({ tasks: [], outOfDate });
  });

  it('given no warning, when a read answers, then outOfDate is false; a command that is not a read has no such field', () => {
    // Arrange
    const read = capture(true);
    read.output.reading = true;
    const write = capture(true);

    // Act
    read.output.result({ tasks: [] }, () => 'text');
    write.output.warning('projects-out-of-date', 'Something.');
    write.output.result({ synced: false }, () => 'text');

    // Assert
    expect(JSON.parse(read.stdout.join(''))).toEqual({ tasks: [], outOfDate: false });
    expect(JSON.parse(write.stdout.join(''))).toEqual({ synced: false });
  });

  it('given text mode, when a read answers, then its text is unchanged', () => {
    // Arrange
    const { output, stdout } = capture(false);
    output.reading = true;

    // Act
    output.result({ tasks: [] }, () => 'No tasks.');

    // Assert
    expect(stdout).toEqual(['No tasks.\n']);
  });
});

describe('describeError', () => {
  it('given a Mosaic error, when described, then answers its code and message', () => {
    // Act
    const described = describeError(new MosaicError('some-code', 'Some message.'));

    // Assert
    expect(described).toEqual({ code: 'some-code', message: 'Some message.' });
  });

  it('given any other error, when described, then answers a generic message without its details', () => {
    // Act
    const described = describeError(new Error('SELECT secret FROM keys'));

    // Assert
    expect(described).toEqual({ code: 'internal', message: 'An unexpected error stopped the command.' });
  });
});

describe('exitCodeFor', () => {
  it.each([
    ['usage', 2],
    ['not-available-yet', 3],
    ['data-folder-unusable', 4],
    ['migration-failed', 4],
    ['migration-missing', 4],
    ['schema-too-new', 4],
    ['unsafe-path', 4],
    ['vault-file-not-found', 4],
    ['vault-path-taken', 4],
    ['vault-folder-gone', 4],
    ['secure-storage-unavailable', 5],
    ['key-file-insecure', 5],
    ['remote-unavailable', 6],
    ['remote-timeout', 6],
    ['checkout-unavailable', 6],
    ['payments-disabled', 8],
    ['subscription-exists', 8],
    ['move-subscription-required', 8],
    ['remote-unauthorized', 7],
    ['challenge-expired', 7],
    ['session-ended', 7],
    ['not-signed-in', 7],
    ['account-email-unknown', 7],
    ['remote-conflict', 8],
    ['credentials-wrong', 8],
    ['two-factor-code-wrong', 8],
    ['sign-in-refused', 8],
    ['too-many-attempts', 8],
    ['remote-refused', 8],
    ['remote-bad-response', 8],
    ['reset-link-unusable', 8],
    ['password-reset-refused', 8],
    ['reauthentication-failed', 8],
    ['agent-device-refused', 8],
    ['passwords-differ', 2],
    ['passphrase-empty', 2],
    ['vault-secret-wrong', 8],
    ['vault-not-found', 8],
    ['wrapped-key-unreadable', 8],
    ['personal-key-unknown', 8],
    ['invalid-server-address', 8],
    ['invalid-identifier', 8],
    ['pairing-code-invalid', 2],
    ['pairing-not-found', 8],
    ['pairing-expired', 8],
    ['pairing-declined', 8],
    ['pairing-already-requested', 8],
    ['pairing-finished', 8],
    ['sealed-key-unreadable', 8],
    ['agent-projects-required', 2],
    ['vault-locked', 8],
    ['passphrase-mismatch', 2],
    ['current-passphrase-empty', 2],
    ['remote-envelope-changed', 8],
    ['recovery-key-empty', 2],
    ['recovery-key-invalid', 2],
    ['recovered-keys-not-kept', 5],
    ['name-invalid', 2],
    ['folder-name-invalid', 2],
    ['templates-folder-not-set', 2],
    ['template-not-found', 2],
    ['project-name-required', 2],
    ['project-name-taken', 2],
    ['project-key-required', 2],
    ['project-key-too-long', 2],
    ['project-key-invalid', 2],
    ['project-key-taken', 2],
    ['project-name-reserved', 2],
    ['project-key-reserved', 2],
    ['project-not-found', 2],
    ['column-name-required', 2],
    ['column-name-taken', 2],
    ['column-limit-reached', 2],
    ['column-minimum-reached', 2],
    ['column-not-found', 2],
    ['column-move-to-itself', 2],
    ['column-position-invalid', 2],
    ['view-name-required', 2],
    ['view-name-too-long', 2],
    ['view-name-taken', 2],
    ['view-type-invalid', 2],
    ['view-setting-invalid', 2],
    ['view-limit-reached', 2],
    ['view-minimum-reached', 2],
    ['view-not-found', 2],
    ['view-ambiguous', 2],
    ['remote-content-key-taken', 8],
    ['internal', 1],
    ['something-new', 1],
  ])('given the code %s, when mapped, then answers exit status %i', (code, expected) => {
    // Act
    const exitCode = exitCodeFor(code);

    // Assert
    expect(exitCode).toBe(expected);
  });
});

describe('UsageError', () => {
  it('given a message, when created, then is a usage error', () => {
    // Act
    const error = new UsageError("unknown command 'nope'");

    // Assert
    expect(describeError(error)).toEqual({ code: 'usage', message: "unknown command 'nope'" });
  });
});
