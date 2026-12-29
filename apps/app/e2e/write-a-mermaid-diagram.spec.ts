import { expect, test, type Locator, type Page } from '@playwright/test';

import { createNote, editorOf, expectNoteText, oneDevice, write } from './support/notes';

// UC-25, writing a Mermaid diagram, through the web app's notes area. A ```mermaid block typed in live preview shows as
// its diagram once the cursor leaves it (step 2); with the cursor in it, its text shows and the diagram below it is drawn
// again as it is edited (step 3). Invalid text shows the error in the diagram's place, the rest of the note as usual
// (AF-01). The diagram is in the theme's colors and is drawn again when the theme switches, chosen or followed from the
// system (AF-02). Read mode shows it too. A diagram's text is the note's: nothing in it runs or loads anything (NFR-19).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 150_000 });

/** Drawing happens once the typing pauses: allow for slower machines. */
const DRAWN = { timeout: 10_000 };

/** The theme's text color (`--bf-text`), as the diagram's SVG carries it. */
const LIGHT_TEXT = '--pele-fg:#0a0a0a;';
const DARK_TEXT = '--pele-fg:#ffffff;';
/** The theme's raised tone (`--bf-raised`), which fills a diagram's shapes. */
const LIGHT_FILL = 'rgb(240, 240, 240)';
const DARK_FILL = 'rgb(38, 38, 38)';

const NOTE = '# Flow\n```mermaid\nflowchart LR\nA[Start] --> B[Done]\n```\nAfter the diagram.';

function diagramIn(scope: Locator): Locator {
  return scope.getByRole('img', { name: 'Mermaid diagram', exact: true });
}

/** The SVG the diagram's image shows, from its `data:` address. */
async function svgOf(image: Locator): Promise<string> {
  const src = (await image.getAttribute('src')) ?? '';
  return decodeURIComponent(src.slice(src.indexOf(',') + 1));
}

/** Whether the browser drew the image: an SVG it could not read has no size. */
async function painted(image: Locator): Promise<boolean> {
  return image.evaluate((element) => {
    const shown = element as HTMLImageElement;
    return shown.complete && shown.naturalWidth > 0;
  });
}

async function expectDrawn(image: Locator, ...holding: string[]) {
  await expect(image).toBeVisible(DRAWN);
  for (const text of holding) {
    await expect.poll(() => svgOf(image), DRAWN).toContain(text);
  }
  await expect.poll(() => painted(image), DRAWN).toBe(true);
}

/**
 * The color the browser painted inside node `id` of the diagram (above its label), read back from a canvas: the
 * theme's raised tone when the theme applies.
 */
async function nodeFill(image: Locator, id: string): Promise<string> {
  return image.evaluate(async (element, node) => {
    const shown = element as HTMLImageElement;
    const svg = decodeURIComponent(shown.src.slice(shown.src.indexOf(',') + 1));
    const at = new RegExp(`data-id="${node}" transform="translate\\(([\\d.]+),([\\d.]+)\\)"`, 'u').exec(svg);
    if (at === null) {
      return 'no node';
    }
    const canvas = document.createElement('canvas');
    canvas.width = shown.naturalWidth;
    canvas.height = shown.naturalHeight;
    const context = canvas.getContext('2d');
    if (context === null) {
      return 'no canvas';
    }
    await shown.decode();
    context.drawImage(shown, 0, 0);
    const [r, g, b] = context.getImageData(Math.round(Number(at[1])), Math.round(Number(at[2])) - 18, 1, 1).data;
    return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
  }, id);
}

function lines(page: Page, name: string): Locator {
  return editorOf(page, name).locator('.cm-line');
}

async function chooseTheme(page: Page, theme: 'System' | 'Light' | 'Dark') {
  // The header's Theme choice; its name also holds the option shown.
  await page.locator('.shell-theme').getByRole('combobox').selectOption({ label: theme });
}

test('given a note in live preview, when a Mermaid block is written, edited, broken and read, then its diagram follows the text and the theme (main flow, AF-01, AF-02)', async ({
  page,
}) => {
  // Arrange
  await page.emulateMedia({ colorScheme: 'light' });
  await oneDevice(page);
  await chooseTheme(page, 'Light');

  // Act: the block is typed; the cursor ends on the line after it.
  await createNote(page, 'Flow', NOTE);

  // Assert
  const editor = editorOf(page, 'Flow');
  await expectNoteText(page, 'Flow', NOTE);
  await expectDrawn(diagramIn(editor), '>Start</text>', '>Done</text>', LIGHT_TEXT);
  await expect(lines(page, 'Flow')).toHaveText(['Flow', 'After the diagram.']);
  await expect.poll(() => nodeFill(diagramIn(editor), 'A'), DRAWN).toBe(LIGHT_FILL);

  // Act: the diagram is clicked, which shows its text, and the text is edited.
  await diagramIn(editor).click();
  await expect(lines(page, 'Flow').filter({ hasText: 'A[Start] --> B[Done]' })).toBeVisible();
  await lines(page, 'Flow').filter({ hasText: 'A[Start] --> B[Done]' }).click();
  await page.keyboard.press('End');
  for (const key of Array<string>('Done]'.length).fill('Backspace')) {
    await page.keyboard.press(key);
  }
  await page.keyboard.insertText('Finished]');

  // Assert: drawn again below the text being edited.
  await expectDrawn(diagramIn(editor), '>Finished</text>');
  await expect(lines(page, 'Flow').filter({ hasText: 'A[Start] --> B[Finished]' })).toBeVisible();

  // Act: the cursor leaves the block.
  await page.keyboard.press('ControlOrMeta+End');

  // Assert
  await expect(lines(page, 'Flow')).toHaveText(['Flow', 'After the diagram.']);
  await expectDrawn(diagramIn(editor), '>Finished</text>');

  // Act: the text made invalid (AF-01).
  await write(page, 'Flow', '# Flow\n```mermaid\nflowchart LR\nA --> (\n```\nSome **bold** after.');

  // Assert
  const error = editor.locator('.cm-diagram').getByRole('status');
  await expect(error).toContainText('This diagram cannot be drawn.', DRAWN);
  await expect(error).toContainText('Parse error');
  await expect(diagramIn(editor)).toHaveCount(0);
  await expect(lines(page, 'Flow')).toHaveText(['Flow', 'Some **bold** after.']);
  await page.keyboard.press('ControlOrMeta+Home');
  await expect(lines(page, 'Flow')).toHaveText(['# Flow', 'Some bold after.']);
  await expect(editor.locator('.cm-md-strong')).toHaveText('bold');
  await expect(error).toContainText('Parse error');

  // Act: fixed again, then the theme switched to dark (AF-02).
  await write(page, 'Flow', NOTE);
  await expectDrawn(diagramIn(editor), LIGHT_TEXT);
  await chooseTheme(page, 'Dark');

  // Assert
  await expectDrawn(diagramIn(editor), DARK_TEXT);
  await expect.poll(() => nodeFill(diagramIn(editor), 'A'), DRAWN).toBe(DARK_FILL);

  // Act: the theme follows the system, which is light, then dark.
  await chooseTheme(page, 'System');
  await expectDrawn(diagramIn(editor), LIGHT_TEXT);
  await page.emulateMedia({ colorScheme: 'dark' });

  // Assert
  await expectDrawn(diagramIn(editor), DARK_TEXT);
  await expect.poll(() => nodeFill(diagramIn(editor), 'A'), DRAWN).toBe(DARK_FILL);

  // Act: read mode.
  await page.getByRole('button', { name: 'Read', exact: true }).click();

  // Assert
  const read = page.getByRole('article', { name: 'Flow' });
  await expectDrawn(diagramIn(read), '>Start</text>', '>Done</text>', DARK_TEXT);
  await expect(read.getByRole('heading', { name: 'Flow', level: 1 })).toBeVisible();
  await expect(read.getByText('After the diagram.', { exact: true })).toBeVisible();
  await expect(read.locator('pre, code, svg')).toHaveCount(0);
});

test('given a diagram whose text holds scripts, handlers and links, when shown, clicked and read, then nothing in it runs or loads (NFR-19)', async ({
  page,
}) => {
  // Arrange
  const outside: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.hostname === 'evil.example' || url.pathname === '/x') {
      outside.push(request.url());
    }
  });
  await oneDevice(page);
  const hostile = [
    '```mermaid',
    'flowchart LR',
    'A["<img src=x onerror=window.__pwned=1>"] --> B["<script>window.__pwned=1</script>"]',
    'click A "javascript:window.__pwned=1"',
    'click B href "https://evil.example/" _blank',
    'C@{ img: "https://evil.example/i.png", label: "outside" } --> A',
    '```',
    'end',
  ].join('\n');

  // Act
  await createNote(page, 'Hostile', hostile);
  const editor = editorOf(page, 'Hostile');
  await expectDrawn(diagramIn(editor));
  await diagramIn(editor).click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+End');
  await expectDrawn(diagramIn(editor));
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  const read = page.getByRole('article', { name: 'Hostile' });
  await expectDrawn(diagramIn(read));
  await diagramIn(read).click();

  // Assert
  expect(await page.evaluate(() => (window as { __pwned?: unknown }).__pwned)).toBeUndefined();
  await expect(read.locator('script, svg, a[href], [onerror]')).toHaveCount(0);
  expect(outside).toEqual([]);
  await expect(page).toHaveURL(/\/notes$/u);
});
