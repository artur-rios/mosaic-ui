import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The executable under test: the Linux build, or MOSAIC_CLI_EXECUTABLE. */
export const executable =
  process.env.MOSAIC_CLI_EXECUTABLE ?? join(import.meta.dirname, '..', 'dist', 'linux-x64', 'mosaic');

export async function assertBuilt(): Promise<void> {
  try {
    await access(executable);
  } catch {
    throw new Error(`${executable} is missing: run npm run build:cli first`);
  }
}

export interface MosaicResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  env?: Record<string, string>;
  executable?: string;
  /** What standard input holds; without it, standard input stays open and empty. */
  input?: string;
  /** The working folder: the tests' own by default. */
  cwd?: string;
}

/**
 * Runs the executable with a clean environment: a home of its own, so nothing reaches the user's real data
 * folder, plus the variables a test passes. The session bus is passed on, so a machine with a keychain uses it.
 */
export function mosaic(args: string[], home: string, options: RunOptions = {}): Promise<MosaicResult> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home, ...options.env };
  if (process.env.DBUS_SESSION_BUS_ADDRESS !== undefined) {
    env.DBUS_SESSION_BUS_ADDRESS = process.env.DBUS_SESSION_BUS_ADDRESS;
  }
  return new Promise((resolve) => {
    const child = execFile(
      options.executable ?? executable,
      args,
      { env, timeout: 20_000, ...(options.cwd === undefined ? {} : { cwd: options.cwd }) },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({ exitCode: typeof code === 'number' ? code : 0, stdout, stderr });
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
  });
}

/** The executable running in a pseudo-terminal: what it printed so far, and a way to type into it. */
export interface MosaicInTerminal {
  /** Everything it wrote to the terminal so far, stdout and stderr together, without carriage returns. */
  output(): string;
  /** Resolves with the first match of `pattern` in what it wrote, waiting up to `timeoutMs`. */
  waitFor(pattern: RegExp, timeoutMs?: number): Promise<RegExpExecArray>;
  /** Types `text` at its terminal. */
  type(text: string): void;
  done: Promise<{ exitCode: number; output: string }>;
}

function quoted(argument: string): string {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/**
 * Runs the executable as mosaic() does, but at a terminal: util-linux's `script` gives it a pseudo-terminal, so the
 * commands that need a person (FR-CL-10) ask, and the test answers with `type`.
 */
export function mosaicInTerminal(args: string[], home: string, options: RunOptions = {}): MosaicInTerminal {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home, TERM: 'dumb', ...options.env };
  const command = [options.executable ?? executable, ...args].map(quoted).join(' ');
  const child = spawn('script', ['--quiet', '--return', '--flush', '--command', command, '/dev/null'], { env });
  let written = '';
  const append = (chunk: Buffer) => {
    written += chunk.toString('utf8').replaceAll('\r', '');
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  const done = new Promise<{ exitCode: number; output: string }>((resolve) => {
    child.on('close', (code) => {
      clearTimeout(timer);
      child.stdin.end();
      resolve({ exitCode: code ?? 1, output: written });
    });
  });
  return {
    output: () => written,
    async waitFor(pattern, timeoutMs = 20_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const match = pattern.exec(written);
        if (match !== null) {
          return match;
        }
        if (Date.now() > deadline || child.exitCode !== null) {
          throw new Error(`The CLI did not print ${String(pattern)} in time.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    type(text) {
      child.stdin.write(text);
    },
    done,
  };
}

/** Temporary folders made by a test file, removed after each test. */
export function temporaryFolders() {
  const folders: string[] = [];
  return {
    make: async (): Promise<string> => {
      const folder = await mkdtemp(join(tmpdir(), 'mosaic-cli-e2e-'));
      folders.push(folder);
      return folder;
    },
    removeAll: async (): Promise<void> => {
      for (const folder of folders.splice(0)) {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
