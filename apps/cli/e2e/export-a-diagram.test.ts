import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { assertBuilt, mosaic, temporaryFolders } from './mosaic';

// UC-27's Mermaid diagrams through the executable (FR-DG-07, UC-70): a note with two ```mermaid blocks, in a vault kept
// on this computer, has its diagrams listed, and exported as the diagram's source, as an SVG and as a PNG drawn inside
// the executable, with nothing fetched. A diagram that cannot be drawn exits 4 and writes nothing.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const NOTE = [
  '# Release',
  '',
  '```mermaid',
  'flowchart LR',
  '  Build --> Test --> Ship',
  '```',
  '',
  '```mermaid',
  'flowchart LR',
  '  A -->',
  '```',
  '',
].join('\n');

const folders = temporaryFolders();

beforeAll(assertBuilt);
afterEach(folders.removeAll);

/** A CLI whose vault is kept on this computer, holding the note `Work/Release.md`. */
async function cliWithNote() {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' };
  const run = (args: string[], input?: string) =>
    mosaic(args, home, { env, cwd: home, ...(input === undefined ? {} : { input }) });
  expect((await run(['init', '--keep', 'device', '--json', '--no-input'])).exitCode).toBe(0);
  expect((await run(['note', 'create', 'Release', '--folder', 'Work', '--json'])).exitCode).toBe(0);
  expect((await run(['note', 'edit', 'Work/Release', '--stdin', '--json', '--no-input'], NOTE)).exitCode).toBe(0);
  return { home, run };
}

function lastJson(text: string): unknown {
  return JSON.parse(text.trim().split('\n').pop() ?? '');
}

describe('mosaic diagram (UC-27, FR-DG-07, UC-70)', () => {
  it('given a note with two diagrams, when they are listed and the first exported as mmd, svg and png, then each file is written here', async () => {
    // Arrange
    const { home, run } = await cliWithNote();

    // Act
    const listed = await run(['diagram', 'list', 'Work/Release', '--json']);
    const source = await run(['diagram', 'export', 'Work/Release', '--number', '1', '--format', 'mmd', '--json']);
    const svg = await run(['diagram', 'export', 'Work/Release', '--number', '1', '--format', 'svg', '--json']);
    const png = await run(['diagram', 'export', 'Work/Release', '--number', '1', '--format', 'png', '--json']);

    // Assert
    expect(lastJson(listed.stdout)).toEqual({
      path: 'Work/Release.md',
      diagrams: [
        { number: 1, line: 3, type: 'flowchart' },
        { number: 2, line: 8, type: 'flowchart' },
      ],
      outOfDate: false,
    });
    expect([source.exitCode, svg.exitCode, png.exitCode]).toEqual([0, 0, 0]);
    expect(lastJson(source.stdout)).toMatchObject({ number: 1, format: 'mmd', output: join(home, 'Release 1.mmd') });
    expect(await readFile(join(home, 'Release 1.mmd'), 'utf8')).toBe('flowchart LR\n  Build --> Test --> Ship\n');
    const image = await readFile(join(home, 'Release 1.svg'), 'utf8');
    expect(image).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u);
    expect(image).toContain('Ship');
    expect(image).not.toMatch(/https?:\/\/(?!www\.w3\.org\/)/u);
    const bytes = await readFile(join(home, 'Release 1.png'));
    expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(lastJson(png.stdout)).toMatchObject({ format: 'png', bytes: bytes.length });
  });

  it('given a diagram that cannot be drawn, when exported as an image, then it exits 4 with the reason and writes nothing; its source still exports', async () => {
    // Arrange
    const { home, run } = await cliWithNote();

    // Act
    const image = await run(['diagram', 'export', 'Work/Release', '--number', '2', '--format', 'png', '--json']);
    const source = await run(['diagram', 'export', 'Work/Release', '--number', '2', '--format', 'mmd']);

    // Assert
    expect(image.exitCode).toBe(4);
    expect(lastJson(image.stderr)).toMatchObject({
      error: { code: 'diagram-not-drawn', message: expect.stringContaining('Diagram 2 of Work/Release.md') as string },
    });
    await expect(readFile(join(home, 'Release 2.png'))).rejects.toThrow();
    expect(source.exitCode).toBe(0);
    expect(await readFile(join(home, 'Release 2.mmd'), 'utf8')).toBe('flowchart LR\n  A -->\n');
  });
});
