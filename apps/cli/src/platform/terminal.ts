import { createInterface } from 'node:readline/promises';

import { InputCancelledError } from './errors';

/**
 * The CLI's input: whether a person can be asked (FR-CL-10), the questions themselves, and standard input as data.
 * Questions go to stderr, so stdout keeps only the command's result.
 */
export interface Terminal {
  /** Whether standard input is a terminal, where a person can answer. */
  readonly interactive: boolean;
  /** Asks and reads one line; `hidden` reads it without echoing it, for a password. */
  ask(question: string, options?: { hidden?: boolean }): Promise<string>;
  /** Standard input, read to its end. */
  readStdin(): Promise<string>;
}

export interface TerminalInput extends NodeJS.ReadableStream {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
}

const ENTER = new Set(['\r', '\n', '\u0004']);
const CTRL_C = '\u0003';
const BACKSPACE = new Set(['\u007f', '\b']);

/** One line typed in raw mode, so the terminal echoes nothing of it. */
function readHidden(input: TerminalInput, output: NodeJS.WritableStream, question: string): Promise<string> {
  output.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error?: Error) => {
      input.off('data', onData);
      input.setRawMode?.(false);
      input.pause();
      output.write('\n');
      if (error === undefined) {
        resolve(value);
      } else {
        reject(error);
      }
    };
    const onData = (chunk: Buffer | string) => {
      for (const char of typeof chunk === 'string' ? chunk : chunk.toString('utf8')) {
        if (ENTER.has(char)) {
          finish();
          return;
        }
        if (char === CTRL_C) {
          finish(new InputCancelledError());
          return;
        }
        value = BACKSPACE.has(char) ? Array.from(value).slice(0, -1).join('') : value + char;
      }
    };
    input.setRawMode?.(true);
    input.on('data', onData);
    input.resume();
  });
}

export function createNodeTerminal(
  input: TerminalInput = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): Terminal {
  return {
    interactive: input.isTTY === true,

    async ask(question, options = {}) {
      if (options.hidden === true) {
        return readHidden(input, output, question);
      }
      const lines = createInterface({ input, output, terminal: false });
      try {
        return await lines.question(question);
      } finally {
        lines.close();
      }
    },

    async readStdin() {
      const chunks: Buffer[] = [];
      for await (const chunk of input) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      return Buffer.concat(chunks).toString('utf8');
    },
  };
}
