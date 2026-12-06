import { randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-27 through the built executable: one CLI of the account adds an Excalidraw drawing to the vault (`mosaic note
// attach`), and a second one exports it with `mosaic drawing export`, after one sync, as an SVG and as a PNG. The images
// are drawn inside the executable, with the fonts it holds: the SVG has its font written in and names no address, the
// PNG is twice its size. A file already where the image would go is replaced only with --force; a file that is not a
// valid drawing, or no drawing at all, exits without writing anything.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function unlockedCli(email: string) {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${PASSPHRASE}\n`,
  });
  expect(unlock.exitCode).toBe(0);
  return { home, env };
}

/** An Excalidraw drawing of a rectangle with a word in it, as Excalidraw saves one. */
function drawing(): string {
  const common = {
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 11,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
  };
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements: [
      { ...common, type: 'rectangle', id: 'box', index: 'a0', x: 0, y: 0, width: 240, height: 120 },
      {
        ...common,
        type: 'text',
        id: 'word',
        index: 'a1',
        x: 24,
        y: 40,
        width: 180,
        height: 25,
        text: 'Quarterly plan',
        originalText: 'Quarterly plan',
        fontSize: 20,
        fontFamily: 5,
        textAlign: 'left',
        verticalAlign: 'top',
        containerId: null,
        lineHeight: 1.25,
        autoResize: true,
      },
    ],
    appState: { viewBackgroundColor: '#ffffff' },
    files: {},
  });
}

/** A second CLI of the account adds the file `content` to a note as `name`: it lands in the attachments folder. */
async function addedByAnotherCli(email: string, name: string, content: string): Promise<void> {
  const other = await unlockedCli(email);
  expect((await mosaic(['note', 'create', 'Trip', '--json'], other.home, { env: other.env })).exitCode).toBe(0);
  const file = join(other.home, name);
  await writeFile(file, content);
  const attached = await mosaic(['note', 'attach', 'Trip', file, '--json', '--no-input'], other.home, {
    env: other.env,
  });
  expect(attached.exitCode).toBe(0);
  expect(JSON.parse(attached.stdout)).toMatchObject({ path: `attachments/${name}`, synced: true });
}

function errorOf(stderr: string): unknown {
  return JSON.parse(stderr.trim().split('\n').at(-1) ?? '');
}

/** The width and height an SVG says it has. */
function svgSize(svg: string): { width: number; height: number } {
  const tag = /<svg\b[^>]*>/u.exec(svg)?.[0] ?? '';
  return {
    width: Number(/\swidth="([\d.]+)"/u.exec(tag)?.[1]),
    height: Number(/\sheight="([\d.]+)"/u.exec(tag)?.[1]),
  };
}

test('given a drawing another CLI added, when exported as SVG and PNG, then each image is drawn here with its fonts, the PNG at twice the size, and an image already there is replaced only with --force (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  await addedByAnotherCli(email, 'Plan.excalidraw', drawing());
  const cli = await unlockedCli(email);

  // Act: SVG, named after the drawing in the working folder.
  const svg = await mosaic(['drawing', 'export', 'attachments/plan', '--format', 'svg', '--json'], cli.home, {
    env: cli.env,
    cwd: cli.home,
  });

  // Assert
  expect(svg.exitCode).toBe(0);
  const svgPath = join(cli.home, 'Plan.svg');
  const svgText = await readFile(svgPath, 'utf8');
  expect(JSON.parse(svg.stdout)).toEqual({
    path: 'attachments/Plan.excalidraw',
    format: 'svg',
    output: svgPath,
    bytes: Buffer.byteLength(svgText),
  });
  expect(svgText.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svgText).toContain('Quarterly plan');
  expect(svgText).toMatch(/@font-face \{ font-family: Excalifont; src: url\(data:font\/woff2;base64,/u);
  const addresses = [...svgText.matchAll(/[a-z][a-z0-9+.-]*:\/\/?[^\s"')]+/giu)].map(([address]) => address);
  expect(addresses.filter((address) => !address.startsWith('http://www.w3.org/'))).toEqual([]);

  // Act: PNG, where --output says.
  const pngPath = join(cli.home, 'plan-image.png');
  const png = await mosaic(
    ['drawing', 'export', 'attachments/Plan.excalidraw', '--format', 'png', '-o', pngPath],
    cli.home,
    {
      env: cli.env,
    },
  );

  // Assert
  expect(png.exitCode).toBe(0);
  expect(png.stdout).toBe(`Exported attachments/Plan.excalidraw as PNG to ${pngPath}.\n`);
  const pngBytes = await readFile(pngPath);
  expect([...pngBytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  const { width, height } = svgSize(svgText);
  expect([pngBytes.readUInt32BE(16), pngBytes.readUInt32BE(20)]).toEqual([Math.ceil(width * 2), Math.ceil(height * 2)]);

  // Act: again, over the SVG, without and then with --force.
  const refused = await mosaic(
    ['drawing', 'export', 'attachments/plan', '--format', 'png', '-o', svgPath, '--json'],
    cli.home,
    {
      env: cli.env,
    },
  );
  const forced = await mosaic(
    ['drawing', 'export', 'attachments/plan', '--format', 'png', '-o', svgPath, '--force'],
    cli.home,
    {
      env: cli.env,
    },
  );

  // Assert
  expect(refused.exitCode).toBe(2);
  expect(errorOf(refused.stderr)).toMatchObject({ error: { code: 'output-exists' } });
  expect(forced.exitCode).toBe(0);
  expect([...(await readFile(svgPath)).subarray(0, 8)]).toEqual(PNG_SIGNATURE);
});

test('given a file that is not a valid drawing, or no drawing, when exported, then it exits saying so and writes nothing (UC-26 AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  await addedByAnotherCli(email, 'Broken.excalidraw', '{"type":"not a drawing"}');
  const cli = await unlockedCli(email);
  const output = join(cli.home, 'out.png');

  // Act
  const invalid = await mosaic(
    ['drawing', 'export', 'attachments/Broken', '--format', 'png', '-o', output, '--json'],
    cli.home,
    {
      env: cli.env,
    },
  );
  const missing = await mosaic(['drawing', 'export', 'Nowhere', '--format', 'png', '-o', output, '--json'], cli.home, {
    env: cli.env,
  });

  // Assert
  expect(invalid.exitCode).toBe(4);
  expect(errorOf(invalid.stderr)).toMatchObject({ error: { code: 'drawing-invalid' } });
  expect(missing.exitCode).toBe(2);
  expect(errorOf(missing.stderr)).toMatchObject({ error: { code: 'drawing-not-found' } });
  await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
});
