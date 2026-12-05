import { expect, test, type Page } from '@playwright/test';

import {
  createNote,
  cursorLine,
  editorOf,
  expectNoteText,
  fileTree,
  newNoteForm,
  openNote,
  twoDevices,
} from './support/notes';

// UC-21, linking notes, through the web app's notes area. The User types `[[` and picks a note from the suggestions,
// then `[[Idea#` and picks one of its headings; follows the link, and the note it leads to lists the linking note among
// its backlinks with the line as context. A note another device writes, linking to the open one, shows in its
// backlinks once synced. A link to a heading opens the note at the heading; one whose heading is gone opens it at its
// start and says so (AF-02). A link to a note not created yet shows as missing, and following it offers the new-note
// form, filled in, which creates the note (AF-01). Read mode shows links as links, followed by a click.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

function backlinks(page: Page) {
  return page.getByRole('region', { name: 'Backlinks', exact: true });
}

/** The link marked in the open note `name`'s editor whose text, between its brackets, is `text`. */
function linkIn(page: Page, name: string, text: string) {
  return editorOf(page, name)
    .locator('.cm-wikilink')
    .filter({ hasText: new RegExp(`^${text}$`, 'u') });
}

/**
 * Picks the suggestion labelled `label` with the mouse, once the list holds the answer to everything typed. While the
 * suggestions for the latest keystroke are still being read, the list shows the previous ones disabled
 * (`cm-tooltip-autocomplete-disabled`), and Enter there types a line break; a click applies the suggestion at once,
 * where Enter is also ignored for the list's first 75 ms (@codemirror/autocomplete's `interactionDelay`).
 */
async function pick(page: Page, label: string) {
  const list = page.locator('.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled)');
  const option = list
    .getByRole('listbox', { name: 'Completions' })
    .getByRole('option')
    .filter({ has: page.locator('.cm-completionLabel', { hasText: new RegExp(`^${label}$`, 'u') }) });
  await expect(option).toHaveCount(1);
  await option.click();
  await expect(list).toHaveCount(0);
}

test('given notes, when a link is typed from the suggestions and followed, then the note opens at its heading, lists its backlinks with context, also from another device, and a missing note can be created (main flow, AF-01, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'Idea', '# Idea\n\nIntro.\n\n## Plan\n\nThe plan.\n', 'Projects');
  await fileTree(a).getByRole('button', { name: 'New note', exact: true }).click();
  await newNoteForm(a).getByLabel('Name', { exact: true }).fill('Index');
  await newNoteForm(a).getByRole('button', { name: 'Create the note' }).click();
  await expect(editorOf(a, 'Index')).toBeFocused();

  // Act: `[[` suggests the notes by name, then `#` the chosen note's headings (step 1).
  await a.keyboard.type('See [[Ide');
  await pick(a, 'Idea');
  await expectNoteText(a, 'Index', 'See [[Idea]]');
  await a.keyboard.type(' and [[Idea#Pl');
  await pick(a, 'Plan');
  await expectNoteText(a, 'Index', 'See [[Idea]] and [[Idea#Plan]]');
  await a.keyboard.type(' and [[Idea#Gone]] and [[Later]]');

  // Assert: the shortest link that leads to the note, as Obsidian writes it.
  await expectNoteText(a, 'Index', 'See [[Idea]] and [[Idea#Plan]] and [[Idea#Gone]] and [[Later]]');
  await expect(a.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible();
  await expect(linkIn(a, 'Index', 'Later')).toHaveClass(/cm-wikilink-missing/u);
  await expect(linkIn(a, 'Index', 'Later')).toHaveAttribute('title', /No note “Later” yet/u);

  // Act: the link followed (step 3).
  await linkIn(a, 'Index', 'Idea').click({ modifiers: ['ControlOrMeta'] });

  // Assert: the note, and its backlinks with their context.
  await expect(editorOf(a, 'Idea')).toBeVisible();
  await expect(backlinks(a).getByRole('button', { name: 'Index', exact: true })).toBeVisible(LIVE);
  const context = backlinks(a).getByRole('button', {
    name: 'See [[Idea]] and [[Idea#Plan]] and [[Idea#Gone]] and [[Later]]',
    exact: true,
  });
  await expect(context.first().locator('mark')).toHaveText('[[Idea]]');

  // Act: another device writes a note linking to it.
  await createNote(b, 'From B', 'Written on B: [[Idea]]\n');

  // Assert: it shows in the open note's backlinks once synced.
  await expect(backlinks(a).getByRole('button', { name: 'From B', exact: true })).toBeVisible(LIVE);
  await expect(backlinks(a).getByRole('button', { name: 'Written on B: [[Idea]]', exact: true })).toBeVisible();

  // Act: the backlink's context opens the linking note; the heading link followed from the keyboard.
  await context.first().click();
  await expect(editorOf(a, 'Index')).toBeFocused();
  await linkIn(a, 'Index', 'Idea#Plan').click();
  await a.keyboard.press('Alt+Enter');

  // Assert: the note opens at the heading.
  await expect(editorOf(a, 'Idea')).toBeFocused();
  await expect.poll(() => cursorLine(a, 'Idea')).toBe(5);

  // Act: a heading that is gone (AF-02).
  await openNote(a, 'Index');
  await linkIn(a, 'Index', 'Idea#Gone').click({ modifiers: ['ControlOrMeta'] });

  // Assert
  await expect(
    a.getByRole('status').filter({ hasText: '“Idea” has no heading “Gone”: it opens at its start.' }),
  ).toBeVisible();
  await expect.poll(() => cursorLine(a, 'Idea')).toBe(1);

  // Act: a note not created yet (AF-01).
  await openNote(a, 'Index');
  await linkIn(a, 'Index', 'Later').click({ modifiers: ['ControlOrMeta'] });

  // Assert: the new-note form, filled in as Obsidian would place it: the vault's top.
  await expect(newNoteForm(a).getByLabel('Name', { exact: true })).toHaveValue('Later');
  await expect(newNoteForm(a).getByLabel('Folder', { exact: true })).toHaveValue('');
  await newNoteForm(a).getByRole('button', { name: 'Create the note' }).click();
  await expect(editorOf(a, 'Later')).toBeVisible();
  await expect(backlinks(a).getByRole('button', { name: 'Index', exact: true })).toBeVisible(LIVE);

  // Act: read mode.
  await openNote(a, 'Index');
  await expect(linkIn(a, 'Index', 'Later')).not.toHaveClass(/cm-wikilink-missing/u);
  await a.getByRole('button', { name: 'Read', exact: true }).click();
  await a.getByRole('article', { name: 'Index' }).getByRole('link', { name: 'Idea > Plan', exact: true }).click();

  // Assert
  await expect(a.getByRole('article', { name: 'Idea' })).toBeVisible();
  await bContext.close();
});
