import { readFile } from 'node:fs/promises';

import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  createNote,
  editorOf,
  expectNoteText,
  fileTree,
  noteText,
  openNote,
  syncStatus,
  twoDevices,
} from './support/notes';

// UC-23, adding an attachment, through the web app's notes area. The User picks a PNG and a PDF for a note: both are
// copied into the attachments folder, their embeds go in at the cursor, and both show inside the note, in live preview
// and in read mode, the PDF's page drawn by pdf.js from the vault's bytes; another device of the account syncs and
// shows the image too. An SVG shows as a picture, its script never running. An image pasted is named for when it was
// pasted, a file dropped goes where it fell. A file notes cannot show is a link, which downloads it on the web
// (AF-03). A file larger than the account's item limit (2 MiB in these journeys), which the app reads with the
// account's details once signed in, is refused before it is copied, saying the limit (AF-01).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

/** A 2×2 PNG, all blue. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNgYPj/n4GBgYEBAA/0Av0RXz5FAAAAAElFTkSuQmCC',
  'base64',
);

/** A PDF of one page, 200 points square, filled blue: pdf.js reads it without a cross-reference table. */
const PDF = Buffer.from(
  [
    '%PDF-1.4',
    '1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj',
    '2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj',
    '3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>> endobj',
    '4 0 obj <</Length 27>> stream',
    '0 0 1 rg 0 0 200 200 re f',
    'endstream endobj',
    'trailer <</Root 1 0 R>>',
    '%%EOF',
    '',
  ].join('\n'),
);

/** An SVG that would mark the page if its script ran. */
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="blue"/>' +
    '<script>parent.window.hacked = true; window.hacked = true;</script></svg>',
);

function attachControl(page: Page) {
  return page.getByLabel('Attach a file', { exact: true });
}

/** Whether `image` loaded: an image that failed, or was blocked, has no natural width. */
async function expectLoaded(image: Locator) {
  await expect(image).toBeVisible(LIVE);
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
}

/** The colour at the middle of `canvas`, once pdf.js drew it. */
async function middleOf(canvas: Locator): Promise<number[]> {
  return canvas.evaluate((element) => {
    const drawn = element as HTMLCanvasElement;
    const pixel = drawn.getContext('2d')?.getImageData(drawn.width / 2, drawn.height / 2, 1, 1).data;
    return pixel === undefined ? [] : [...pixel];
  });
}

test('given a note, when a PNG and a PDF are picked, then both show inside it, in live preview and read mode, and on another device (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b } = await twoDevices(page, browser);
  await createNote(a, 'Trip', '# Trip\n');

  // Act
  await attachControl(a).setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: PNG },
    { name: 'paper.pdf', mimeType: 'application/pdf', buffer: PDF },
  ]);

  // Assert: the files are in the attachments folder, their embeds where the cursor was (steps 2 and 3).
  await expectNoteText(a, 'Trip', '# Trip\n![[photo.png]]\n![[paper.pdf]]');
  await expect(fileTree(a).getByText('photo.png', { exact: true })).toBeVisible();
  await expect(a.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible();
  await expectLoaded(editorOf(a, 'Trip').getByRole('img', { name: 'photo.png', exact: true }));

  // Act: read mode.
  await a.getByRole('button', { name: 'Read', exact: true }).click();

  // Assert
  const article = a.getByRole('article', { name: 'Trip' });
  await expectLoaded(article.getByRole('img', { name: 'photo.png', exact: true }));
  const page1 = article.getByRole('group', { name: 'paper.pdf' }).getByRole('img', { name: 'Page 1 of 1' });
  await expect(page1).toBeVisible(LIVE);
  await expect.poll(() => middleOf(page1), LIVE).toEqual([0, 0, 255, 255]);

  // Assert: another device syncs and shows them too.
  await openNote(b, 'Trip', LIVE.timeout);
  await expectLoaded(editorOf(b, 'Trip').getByRole('img', { name: 'photo.png', exact: true }));
  await expect(editorOf(b, 'Trip').getByRole('group', { name: 'paper.pdf' })).toBeVisible(LIVE);
});

test('given a note, when an SVG is picked, an image pasted and a file dropped, then the SVG shows without running its script, the pasted image is named for when it was pasted and the dropped file goes where it fell', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a } = await twoDevices(page, browser);
  await createNote(a, 'Ideas', 'one\ntwo');

  // Act: an SVG picked.
  await attachControl(a).setInputFiles({ name: 'diagram.svg', mimeType: 'image/svg+xml', buffer: SVG });

  // Assert
  await expectNoteText(a, 'Ideas', 'one\ntwo![[diagram.svg]]');
  await a.keyboard.press('ControlOrMeta+Home');
  await expectLoaded(editorOf(a, 'Ideas').getByRole('img', { name: 'diagram.svg', exact: true }));
  expect(await a.evaluate(() => (window as { hacked?: boolean }).hacked)).toBeUndefined();

  // Act: an image pasted at the start of the note, with no text beside it.
  await editorOf(a, 'Ideas').evaluate(
    (editor, bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    },
    [...PNG],
  );

  // Assert: in the tree (a sync may show it there first) and in the note, where the cursor was.
  await expect(fileTree(a).getByText(/^Pasted image \d{14}\.png$/u)).toBeVisible(LIVE);
  await expect
    .poll(() => noteText(a, 'Ideas'))
    .toMatch(/^!\[\[Pasted image \d{14}\.png\]\]one\ntwo!\[\[diagram\.svg\]\]$/u);

  // Act: a file dropped onto the end of the line "one". The page above the note moves as sync says what it does, so
  // the line is measured where the drop happens, in the same task.
  await editorOf(a, 'Ideas').evaluate(
    (editor, bytes) => {
      const line = [...editor.querySelectorAll('.cm-line')].find((each) => each.textContent.endsWith('one'));
      if (line === undefined) {
        throw new Error('The line is not shown.');
      }
      const box = line.getBoundingClientRect();
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], 'drop.png', { type: 'image/png' }));
      editor.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: data,
          clientX: box.right - 2,
          clientY: box.top + box.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    [...PNG],
  );

  // Assert
  await expect(fileTree(a).getByText('drop.png', { exact: true })).toBeVisible(LIVE);
  await expect
    .poll(() => noteText(a, 'Ideas'))
    .toMatch(/^!\[\[Pasted image \d{14}\.png\]\]one!\[\[drop\.png\]\]\ntwo!\[\[diagram\.svg\]\]$/u);
});

test('given a file notes cannot show, when its link is followed in read mode, then the browser downloads it (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a } = await twoDevices(page, browser);
  await createNote(a, 'Data', '');
  const bytes = Buffer.from('PK\u0003\u0004 not much of an archive');
  await attachControl(a).setInputFiles({ name: 'data.zip', mimeType: 'application/zip', buffer: bytes });
  await expectNoteText(a, 'Data', '![[data.zip]]');
  await a.getByRole('button', { name: 'Read', exact: true }).click();

  // Act
  const download = a.waitForEvent('download');
  await a.getByRole('article', { name: 'Data' }).getByRole('link', { name: 'data.zip', exact: true }).click();

  // Assert
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('data.zip');
  expect(await readFile(await saved.path())).toEqual(bytes);
});

test('given a file larger than the item limit, when added, then it is refused before it is copied, saying the limit, and the next within it is added (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a } = await twoDevices(page, browser);
  await createNote(a, 'Videos', '');

  // Act: the account's item limit came with its details at sign-in.
  await attachControl(a).setInputFiles({
    name: 'first.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.alloc(3 * 1024 * 1024, 7),
  });

  // Assert: refused before anything was copied into the vault.
  await expect(a.getByRole('alert')).toHaveText(
    '“first.mp4” is larger than the item limit (2.0 MB): it was not added.',
    LIVE,
  );
  await expect(fileTree(a).getByText('first.mp4', { exact: true })).toHaveCount(0);
  await expect(fileTree(a).getByText('attachments', { exact: true })).toHaveCount(0);
  await expectNoteText(a, 'Videos', '');

  // Act: a file within the limit.
  await attachControl(a).setInputFiles({ name: 'clip.png', mimeType: 'image/png', buffer: PNG });

  // Assert: added and synced, the refused one never having been.
  await expectNoteText(a, 'Videos', '![[clip.png]]', LIVE.timeout);
  await expect(fileTree(a).getByText('clip.png', { exact: true })).toBeVisible(LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(syncStatus(a)).not.toContainText('item limit');
  await expect(fileTree(a).getByText('first.mp4', { exact: true })).toHaveCount(0);
});
