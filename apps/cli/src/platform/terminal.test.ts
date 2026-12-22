import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { InputCancelledError } from './errors';
import { createNodeTerminal } from './terminal';

function streams(isTTY: boolean) {
  const input = Object.assign(new PassThrough(), { isTTY, setRawMode: vi.fn() });
  const output = new PassThrough();
  const written: string[] = [];
  output.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
  return { input, output, written: () => written.join('') };
}

describe('createNodeTerminal', () => {
  it.each([
    [true, true],
    [false, false],
  ])('given input that is a terminal (%s), when made, then is interactive (%s)', (isTTY, interactive) => {
    // Act
    const terminal = createNodeTerminal(streams(isTTY).input, new PassThrough());

    // Assert
    expect(terminal.interactive).toBe(interactive);
  });

  it('given a question, when answered, then reads the line, asking on the output', async () => {
    // Arrange
    const { input, output, written } = streams(true);
    const terminal = createNodeTerminal(input, output);

    // Act
    const answer = terminal.ask('Email: ');
    input.write('ada@example.com\n');

    // Assert
    expect(await answer).toBe('ada@example.com');
    expect(written()).toContain('Email: ');
  });

  it('given a hidden question, when answered, then reads the line in raw mode without echoing it', async () => {
    // Arrange
    const { input, output, written } = streams(true);
    const terminal = createNodeTerminal(input, output);

    // Act
    const answer = terminal.ask('Password: ', { hidden: true });
    input.write('an olx');
    input.write('\u007fd password\r');

    // Assert
    expect(await answer).toBe('an old password');
    expect(written()).toBe('Password: \n');
    expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
  });

  it('given a hidden question, when Ctrl-C is pressed, then is cancelled and leaves raw mode', async () => {
    // Arrange
    const { input, output } = streams(true);
    const terminal = createNodeTerminal(input, output);

    // Act
    const answer = terminal.ask('Password: ', { hidden: true });
    input.write('secr\u0003');

    // Assert
    await expect(answer).rejects.toBeInstanceOf(InputCancelledError);
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('given standard input, when read, then answers all of it', async () => {
    // Arrange
    const { input } = streams(false);
    const terminal = createNodeTerminal(input, new PassThrough());

    // Act
    const read = terminal.readStdin();
    input.end('an old password\n');

    // Assert
    expect(await read).toBe('an old password\n');
  });
});
