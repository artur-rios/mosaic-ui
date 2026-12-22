import { readFile } from 'node:fs/promises';

import { expect, test, type BrowserContext, type Download, type Locator, type Page } from '@playwright/test';

import { createNote, editorOf, fileTree, PASSPHRASE, twoDevices } from './support/notes';
import { syncingDevice } from './support/sync-device';
import { WEB_ORIGIN } from './support/web-origin';

// UC-27, exporting a diagram or a drawing, through the web app. A Mermaid diagram exports from its Export action in live
// preview and in read mode, a drawing from its canvas; the User picks PNG or SVG (step 1), and the browser downloads the
// image (step 2, the web version's "where to save it"). Saved into the vault instead, the image is an attachment, in the
// file tree and on the account's other device (AF-02). An invalid diagram offers no export (AF-01). Nothing of it is
// asked of anywhere but the app and its server; a drawing's fonts come from the app (NFR-19).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 240_000 });

/** Excalidraw and the images load and draw on the first export: allow for slower machines. */
const LIVE = { timeout: 30_000 };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const NOTE = '# Flow\n```mermaid\nflowchart LR\nA[Start] --> B[Done]\n```\nAfter the diagram.';

/** Every address `context`'s pages ask for from now on, workers' included. */
function requestsOf(context: BrowserContext): string[] {
  const urls: string[] = [];
  context.on('request', (request) => {
    urls.push(request.url());
  });
  return urls;
}

/** The addresses that are neither the app's nor its server's (one origin in these journeys) nor in the page itself. */
function outside(urls: readonly string[]): string[] {
  return urls.filter((url) => !url.startsWith(`${WEB_ORIGIN}/`) && !/^(data|blob):/u.test(url));
}

function exportDialog(page: Page, subject: 'diagram' | 'drawing') {
  return page.getByRole('dialog', { name: `Export the ${subject}`, exact: true });
}

/** Picks `format` in the open export dialog and downloads the image: the download, once the browser has it. */
async function download(page: Page, subject: 'diagram' | 'drawing', format: 'PNG' | 'SVG'): Promise<Download> {
  const dialog = exportDialog(page, subject);
  await dialog.getByRole('radio', { name: format, exact: true }).check();
  const started = page.waitForEvent('download', LIVE);
  await dialog.getByRole('button', { name: 'Download', exact: true }).click();
  const done = await started;
  await expect(dialog).toHaveCount(0);
  return done;
}

async function bytesOf(file: Download): Promise<Buffer> {
  return readFile(await file.path());
}

/** A PNG's width in pixels, from its header. */
function pngWidth(png: Buffer): number {
  return png.readUInt32BE(16);
}

function expectPng(png: Buffer) {
  expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
}

function diagramIn(scope: Locator): Locator {
  return scope.getByRole('img', { name: 'Mermaid diagram', exact: true });
}

function canvasScreen(page: Page, name: string) {
  return page.getByRole('region', { name: `Drawing ${name}`, exact: true });
}

/**
 * Draws a rectangle as the User does, Excalidraw's rectangle tool then a drag on the canvas, and writes a word beside
 * it, which Excalidraw draws in its own font.
 */
async function drawRectangleAndText(page: Page) {
  await page.locator('label.ToolIcon', { has: page.getByTestId('toolbar-rectangle') }).click();
  const canvas = page.locator('canvas.excalidraw__canvas.interactive');
  await expect(canvas).toBeVisible(LIVE);
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error('The canvas is not shown.');
  }
  const x = box.x + box.width / 3;
  const y = box.y + box.height / 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 160, y + 100, { steps: 8 });
  await page.mouse.up();
  await page.mouse.dblclick(x + 260, y + 50);
  await expect(page.locator('textarea.excalidraw-wysiwyg')).toBeFocused();
  await page.keyboard.type('Kitchen');
  await page.keyboard.press('Escape');
  await expect(page.locator('textarea.excalidraw-wysiwyg')).toHaveCount(0);
}

test('given a diagram, when exported as SVG and PNG, and into the vault from read mode, then the browser downloads each image and the vault holds the last, on both devices, and nothing reaches outside (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const requests = [a.context(), bContext].map(requestsOf);
  await createNote(a, 'Flow', NOTE);
  const shown = diagramIn(editorOf(a, 'Flow'));
  await expect(shown).toBeVisible(LIVE);

  // Act: Export on the diagram in live preview, SVG (steps 1 and 2).
  await editorOf(a, 'Flow').getByRole('button', { name: 'Export the diagram', exact: true }).click();
  const svg = await download(a, 'diagram', 'SVG');

  // Assert: the diagram's SVG, named after the note, in the theme's colors on its background.
  expect(svg.suggestedFilename()).toBe('Flow diagram.svg');
  const svgText = (await bytesOf(svg)).toString('utf8');
  expect(svgText.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svgText).toContain('>Start</text>');
  expect(svgText).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
  await expect(a.getByRole('status').filter({ hasText: 'Downloaded “Flow diagram.svg”.' })).toBeVisible();

  // Act: the same, PNG (offered first).
  await editorOf(a, 'Flow').getByRole('button', { name: 'Export the diagram', exact: true }).click();
  const png = await download(a, 'diagram', 'PNG');

  // Assert: a PNG of it, twice its size.
  expect(png.suggestedFilename()).toBe('Flow diagram.png');
  const pngBytes = await bytesOf(png);
  expectPng(pngBytes);
  const width = await shown.evaluate((element) => (element as HTMLImageElement).naturalWidth);
  expect(Math.abs(pngWidth(pngBytes) - 2 * width)).toBeLessThanOrEqual(2);

  // Act: read mode, Export, SVG into the vault (AF-02).
  await a.getByRole('button', { name: 'Read', exact: true }).click();
  const article = a.getByRole('article', { name: 'Flow' });
  await expect(diagramIn(article)).toBeVisible(LIVE);
  await article.getByRole('button', { name: 'Export the diagram', exact: true }).click();
  await exportDialog(a, 'diagram').getByRole('radio', { name: 'SVG', exact: true }).check();
  await exportDialog(a, 'diagram').getByRole('button', { name: 'Save to the vault', exact: true }).click();

  // Assert: an attachment in the attachments folder, in the tree, here and on the other device.
  await expect(
    a.getByRole('status').filter({ hasText: 'Saved to the vault as “attachments/Flow diagram.svg”.' }),
  ).toBeVisible(LIVE);
  await expect(fileTree(a).getByText('Flow diagram.svg', { exact: true })).toBeVisible(LIVE);
  await expect(fileTree(b).getByText('Flow diagram.svg', { exact: true })).toBeVisible(LIVE);

  // Assert: nothing was asked of anywhere but the app and its server.
  expect(requests.flatMap(outside)).toEqual([]);
});

test('given an invalid diagram, when shown in live preview and read mode, then no export is offered (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a } = await twoDevices(page, browser);

  // Act
  await createNote(a, 'Broken', '# Broken\n```mermaid\nflowchart LR\nA --> [[[\n```\nAfter.');

  // Assert: live preview shows the error, and no export.
  await expect(editorOf(a, 'Broken').getByText('This diagram cannot be drawn.')).toBeVisible(LIVE);
  await expect(a.getByRole('button', { name: 'Export the diagram', exact: true })).toHaveCount(0);

  // Act: read mode.
  await a.getByRole('button', { name: 'Read', exact: true }).click();

  // Assert: the same.
  const article = a.getByRole('article', { name: 'Broken' });
  await expect(article.getByText('This diagram cannot be drawn.')).toBeVisible(LIVE);
  await expect(a.getByRole('button', { name: 'Export the diagram', exact: true })).toHaveCount(0);
});

test('given a drawing, when exported as PNG and SVG, and as PNG into the vault, then the browser downloads each image with its fonts from the app, and the vault holds the last, on both devices (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext, email } = await twoDevices(page, browser);
  const requests = [a.context(), bContext].map(requestsOf);
  await fileTree(a).getByRole('button', { name: 'New drawing', exact: true }).click();
  const form = a.getByRole('form', { name: 'New drawing' });
  await form.getByLabel('Name', { exact: true }).fill('Plan');
  await form.getByRole('button', { name: 'Create the drawing' }).click();
  const screen = canvasScreen(a, 'Plan');
  await expect(screen.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible(LIVE);
  await drawRectangleAndText(a);

  // Act: Export on the canvas, PNG (steps 1 and 2).
  await screen.getByRole('button', { name: 'Export the drawing', exact: true }).click();
  const png = await download(a, 'drawing', 'PNG');

  // Assert
  expect(png.suggestedFilename()).toBe('Plan.png');
  expectPng(await bytesOf(png));

  // Act: SVG.
  await screen.getByRole('button', { name: 'Export the drawing', exact: true }).click();
  const svg = await download(a, 'drawing', 'SVG');

  // Assert: Excalidraw's SVG of the drawing, its font written in from the app's own copy.
  expect(svg.suggestedFilename()).toBe('Plan.svg');
  const svgText = (await bytesOf(svg)).toString('utf8');
  expect(svgText.startsWith('<svg')).toBe(true);
  expect(svgText).toContain('<path');
  expect(svgText).toMatch(/@font-face \{ font-family: Excalifont; src: url\(data:font\/woff2;base64,/u);
  expect(svgText).not.toMatch(/https?:\/\/(?!www\.w3\.org)/u);

  // Act: PNG into the vault (AF-02).
  await screen.getByRole('button', { name: 'Export the drawing', exact: true }).click();
  await exportDialog(a, 'drawing').getByRole('button', { name: 'Save to the vault', exact: true }).click();

  // Assert: said on the canvas; in the tree once it closes; on the other device; synced as an attachment.
  await expect(
    screen.getByRole('status').filter({ hasText: 'Saved to the vault as “attachments/Plan.png”.' }),
  ).toBeVisible(LIVE);
  await screen.getByRole('button', { name: 'Close the drawing' }).click();
  await expect(fileTree(a).getByText('Plan.png', { exact: true })).toBeVisible(LIVE);
  await expect(fileTree(b).getByText('Plan.png', { exact: true })).toBeVisible(LIVE);
  const other = await syncingDevice(email, PASSPHRASE, 'unlock');
  await expect
    .poll(async () => {
      await other.sync();
      const image = (await other.items()).find((item) => item.name === 'attachments/Plan.png');
      return image === undefined ? null : { kind: image.kind, png: [...image.body.subarray(0, 8)] };
    }, LIVE)
    .toEqual({ kind: 'attachment', png: PNG_SIGNATURE });

  // Assert: nothing was asked of anywhere but the app and its server; the fonts came from the app itself.
  expect(requests.flatMap(outside)).toEqual([]);
  expect(requests.flat().some((url) => url.startsWith(`${WEB_ORIGIN}/excalidraw-assets/fonts/`))).toBe(true);
});
