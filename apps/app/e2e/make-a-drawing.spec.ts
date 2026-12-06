import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

import { createNote, editorOf, fileTree, openNote, PASSPHRASE, twoDevices, uploadsOf, write } from './support/notes';
import { syncingDevice } from './support/sync-device';
import { WEB_ORIGIN } from './support/web-origin';

// UC-26, making a drawing, through the web app's notes area. The User creates a drawing in a folder (step 1), draws a
// rectangle on Excalidraw's canvas with its tool and the mouse (step 2), and closes it: its .excalidraw file is in the
// vault, and syncs. Embedded in a note, it shows as its preview in live preview and read mode, which opens the canvas
// when pressed (step 3); the account's other device shows it too. A name the vault cannot hold is refused (AF-01); a
// file that is not a drawing, synced from another device, is refused and left exactly as it is (AF-02); an embed of a
// drawing that is not there shows as missing (AF-03). Nothing of it reaches outside the app and its server (NFR-19).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 240_000 });

/** Excalidraw loads with the first canvas or preview: allow for slower machines. */
const LIVE = { timeout: 30_000 };

const decoder = new TextDecoder();
const encoder = new TextEncoder();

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

function newDrawingForm(page: Page) {
  return page.getByRole('form', { name: 'New drawing' });
}

function canvasScreen(page: Page, name: string) {
  return page.getByRole('region', { name: `Drawing ${name}`, exact: true });
}

function previewOf(scope: Locator | Page, name: string) {
  return scope.getByRole('img', { name: `Drawing ${name}: open it to draw`, exact: true });
}

/** The SVG a preview shows, read from its blob address in the page. */
async function svgOf(image: Locator): Promise<string> {
  return image.evaluate(async (element) => (await fetch((element as HTMLImageElement).src)).text());
}

/** Waits until `image` is painted from an SVG that draws something: Excalidraw draws a rectangle as paths. */
async function expectDrawn(image: Locator) {
  await expect(image).toBeVisible(LIVE);
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth), LIVE)
    .toBeGreaterThan(0);
  await expect.poll(() => svgOf(image), LIVE).toContain('<path');
}

/**
 * Draws a rectangle as the User does, Excalidraw's rectangle tool then a drag on the canvas, and writes a word beside
 * it (a double click), which Excalidraw draws in its own font.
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

test('given a folder, when a drawing is made in it, drawn on and embedded in a note, then its file syncs and its preview shows and opens it, on both devices, and nothing reaches outside (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext, email } = await twoDevices(page, browser);
  const requests = [...[a.context(), bContext].map(requestsOf)];
  await createNote(a, 'Index', 'Sketches\n', 'Sketches');

  // Act: New drawing in the folder (step 1), named.
  await fileTree(a).getByRole('button', { name: 'New drawing in Sketches', exact: true }).click();
  await newDrawingForm(a).getByLabel('Name', { exact: true }).fill('Plan');
  await newDrawingForm(a).getByRole('button', { name: 'Create the drawing' }).click();

  // Assert: the canvas opens, full screen, on the new drawing.
  await expect(a).toHaveURL(/\/drawing\?path=Sketches%2FPlan\.excalidraw$/u);
  const screen = canvasScreen(a, 'Plan');
  await expect(screen.getByRole('status')).toHaveText('Saved.', LIVE);

  // Act: a rectangle drawn with the tool and the mouse (step 2), then the canvas closed.
  await drawRectangleAndText(a);
  await expect(screen.getByRole('status')).toHaveText(/^(Not saved yet\.|Saving…|Saved\.)$/u);
  await screen.getByRole('button', { name: 'Close the drawing' }).click();

  // Assert: back where the User was, the drawing in the tree.
  await expect(a).toHaveURL(/\/notes$/u);
  await expect(fileTree(a).getByRole('button', { name: 'Open the drawing Sketches/Plan.excalidraw' })).toBeVisible();

  // Assert: its file synced, an Excalidraw scene holding the rectangle, as another device of the account gets it.
  const other = await syncingDevice(email, PASSPHRASE, 'unlock');
  await expect
    .poll(async () => {
      await other.sync();
      const drawing = (await other.items()).find((item) => item.name === 'Sketches/Plan.excalidraw');
      if (drawing === undefined) {
        return null;
      }
      const scene = JSON.parse(decoder.decode(drawing.body)) as { type: string; elements: { type: string }[] };
      return { kind: drawing.kind, type: scene.type, elements: scene.elements.map((element) => element.type) };
    }, LIVE)
    .toEqual({ kind: 'drawing', type: 'excalidraw', elements: ['rectangle', 'text'] });

  // Act: the drawing embedded in a note (step 3).
  // The note is still the open one, back from the canvas: the cursor goes into it.
  await (await openNote(a, 'Index')).click();
  await write(a, 'Index', '![[Plan.excalidraw]]\nAfter the drawing.');

  // Assert: its preview shows in live preview, drawn from the file.
  await expectDrawn(previewOf(editorOf(a, 'Index'), 'Plan.excalidraw'));

  // Act: the preview pressed.
  await previewOf(editorOf(a, 'Index'), 'Plan.excalidraw').click();

  // Assert: the canvas opens on it, and Close comes back to the note.
  await expect(canvasScreen(a, 'Plan').getByRole('status')).toHaveText('Saved.', LIVE);
  await canvasScreen(a, 'Plan').getByRole('button', { name: 'Close the drawing' }).click();
  await expect(a).toHaveURL(/\/notes$/u);

  // Act: read mode.
  await openNote(a, 'Index');
  await a.getByRole('button', { name: 'Read', exact: true }).click();

  // Assert: the preview shows there too, and opens the drawing.
  const article = a.getByRole('article', { name: 'Index' });
  await expectDrawn(previewOf(article, 'Plan.excalidraw'));
  await previewOf(article, 'Plan.excalidraw').click();
  await expect(canvasScreen(a, 'Plan')).toBeVisible(LIVE);
  await canvasScreen(a, 'Plan').getByRole('button', { name: 'Close the drawing' }).click();

  // Assert: the other device has the drawing and shows the note's preview of it.
  await expect(fileTree(b).getByRole('button', { name: 'Open the drawing Sketches/Plan.excalidraw' })).toBeVisible(
    LIVE,
  );
  await openNote(b, 'Index', LIVE.timeout);
  // The note opens with the cursor at its start, on the embed's line, which shows as typed: the cursor leaves it.
  await b.keyboard.press('ControlOrMeta+End');
  await expectDrawn(previewOf(editorOf(b, 'Index'), 'Plan.excalidraw'));

  // Assert: nothing of the canvas, its fonts or its previews was asked of anywhere but the app and its server; the
  // fonts came from the app itself.
  expect(requests.flatMap(outside)).toEqual([]);
  expect(requests.flat().some((url) => url.startsWith(`${WEB_ORIGIN}/excalidraw-assets/fonts/`))).toBe(true);
});

test('given a name the vault cannot hold, when a drawing is created, then the form says why and nothing is made (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a } = await twoDevices(page, browser);
  await fileTree(a).getByRole('button', { name: 'New drawing', exact: true }).click();

  // Act
  await newDrawingForm(a).getByLabel('Name', { exact: true }).fill('Plan: B');
  await newDrawingForm(a).getByRole('button', { name: 'Create the drawing' }).click();

  // Assert
  await expect(newDrawingForm(a).getByRole('alert')).toHaveText(
    'A name cannot contain \\ / : * ? " < > | or control characters.',
  );
  await expect(a).toHaveURL(/\/notes$/u);
  await expect(fileTree(a).getByRole('button', { name: /^Open the drawing/u })).toHaveCount(0);

  // Act: a valid name, then the same name again in another case.
  await newDrawingForm(a).getByLabel('Name', { exact: true }).fill('Plan');
  await newDrawingForm(a).getByRole('button', { name: 'Create the drawing' }).click();
  await expect(canvasScreen(a, 'Plan').getByRole('status')).toHaveText('Saved.', LIVE);
  await canvasScreen(a, 'Plan').getByRole('button', { name: 'Close the drawing' }).click();
  await fileTree(a).getByRole('button', { name: 'New drawing', exact: true }).click();
  await newDrawingForm(a).getByLabel('Name', { exact: true }).fill('plan');
  await newDrawingForm(a).getByRole('button', { name: 'Create the drawing' }).click();

  // Assert
  await expect(newDrawingForm(a).getByRole('alert')).toHaveText('That name is already used in this folder.');
  await expect(fileTree(a).getByRole('button', { name: /^Open the drawing/u })).toHaveCount(1);
});

test('given a file that is not a valid drawing, synced from another device, when opened, then Mosaic says it cannot open it and leaves it exactly as it is (AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: another device of the account uploads a broken drawing.
  const { a, email } = await twoDevices(page, browser);
  const other = await syncingDevice(email, PASSPHRASE, 'unlock');
  const broken = encoder.encode('{"type": "excalidraw", "elements": "not a list"}');
  const saved = await other.save({ kind: 'drawing', name: 'Broken.excalidraw', body: broken });
  await other.sync();
  const uploaded = (await other.item(saved.itemId))?.revision;
  const uploads = uploadsOf(a);

  // Act
  await fileTree(a).getByRole('button', { name: 'Open the drawing Broken.excalidraw' }).click(LIVE);

  // Assert: refused, no canvas.
  const screen = canvasScreen(a, 'Broken');
  await expect(screen.getByRole('alert')).toHaveText(
    'Mosaic cannot open this drawing: it is not a valid Excalidraw file. It is left as it is.',
    LIVE,
  );
  await expect(a.locator('canvas.excalidraw__canvas')).toHaveCount(0);
  await screen.getByRole('button', { name: 'Close the drawing' }).click();
  await expect(a).toHaveURL(/\/notes$/u);

  // Act: embedded in a note.
  await createNote(a, 'Index', '![[Broken.excalidraw]]\nAfter.');

  // Assert: its preview says it cannot be shown.
  await expect(editorOf(a, 'Index').getByText('“Broken.excalidraw” cannot be shown.')).toBeVisible(LIVE);

  // Assert: the device never uploaded the drawing, and the file is byte for byte as it was on the server.
  expect(uploads.filter((request) => request.url().endsWith(`/api/items/${saved.itemId}`))).toEqual([]);
  await other.sync();
  const after = await other.item(saved.itemId);
  expect(after?.revision).toBe(uploaded);
  expect(decoder.decode(after?.body)).toBe(decoder.decode(broken));
});

test('given an embed of a drawing that is not in the vault, when shown, then it is a link marked missing, in live preview and read mode, that offers no note (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a } = await twoDevices(page, browser);

  // Act
  await createNote(a, 'Index', '![[Gone.excalidraw]]\nAfter.');

  // Assert: live preview.
  await expect(editorOf(a, 'Index').locator('.cm-wikilink-missing')).toHaveAttribute(
    'title',
    '“Gone.excalidraw” is not in the vault',
  );
  await expect(previewOf(a, 'Gone.excalidraw')).toHaveCount(0);

  // Act: read mode, the link followed.
  await a.getByRole('button', { name: 'Read', exact: true }).click();
  const link = a
    .getByRole('article', { name: 'Index' })
    .getByRole('link', { name: 'Gone.excalidraw (not in the vault)' });
  await link.click();

  // Assert: it says so; no form to create anything opens.
  await expect(a.getByText('“Gone.excalidraw” is not in the vault.', { exact: true })).toBeVisible();
  await expect(a.getByRole('form', { name: 'New note' })).toHaveCount(0);
  await expect(a).toHaveURL(/\/notes$/u);
});
