import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import { noteTag, noteText } from '../storage/schema';
import type { VaultStore } from '../storage/vault-store';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { NoteIndex, watchedVault, type NoteSearchResult } from './note-index';
import type { MarkedText } from './search';

const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let clock: FakeClock;
let raw: MemoryVaultStore;
let vault: VaultStore;
let index: NoteIndex;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));
  raw = new MemoryVaultStore(clock);
  index = new NoteIndex({ vault: raw, store });
  vault = watchedVault(raw, (paths) => {
    index.changed(paths);
  });
});

afterEach(() => {
  close();
});

/** Writes a file through the vault the app writes through, a moment after the last write. */
async function write(path: string, text: string): Promise<void> {
  clock.advance(1000);
  await vault.write(path, encoder.encode(text));
}

/** Marked text as a reader sees it: each match in brackets. */
function shown(marked: MarkedText): string {
  let text = '';
  let at = 0;
  for (const match of marked.matches) {
    text += `${marked.text.slice(at, match.start)}[${marked.text.slice(match.start, match.end)}]`;
    at = match.end;
  }
  return text + marked.text.slice(at);
}

function summary(result: NoteSearchResult) {
  return { path: result.path, title: shown(result.title), context: shown(result.context), line: result.line };
}

async function pathsFor(query: string, options?: { tag?: string }): Promise<string[]> {
  return (await index.search(query, options)).results.map((result) => result.path);
}

describe('NoteIndex search (UC-22, FR-NO-14)', () => {
  it('given notes, when a word is searched, then the notes holding it are answered best first, with highlighted context', async () => {
    // Arrange
    await write('Projects/Plan.md', '# Plan\n\nSteps for the launch.\n');
    await write('Journal/Monday.md', 'Morning.\n\nWe talked about the plan for the launch, and the plan held.\n');
    await write('Other.md', 'Nothing here.\n');

    // Act
    const found = await index.search('plan');

    // Assert
    expect(found.total).toBe(2);
    expect(found.results.map(summary)).toEqual([
      { path: 'Projects/Plan.md', title: '[Plan]', context: '# [Plan] Steps for the launch.', line: 1 },
      {
        path: 'Journal/Monday.md',
        title: 'Monday',
        context: 'Morning. We talked about the [plan] for the launch, and the [plan] held.',
        line: 3,
      },
    ]);
  });

  it('given notes with accents and capitals, when searched without them or with others, then they are found', async () => {
    // Arrange
    await write('Café.md', 'Über den Fluss, a naïve résumé.\n');

    // Act
    const found = await Promise.all(
      ['cafe', 'CAFÉ', 'uber', 'NAIVE', 'resume', 'Resumé'].map((query) => pathsFor(query)),
    );

    // Assert
    expect(found).toEqual(Array.from({ length: 6 }, () => ['Café.md']));
  });

  it('given notes, when the start of a word is typed, then the notes with words starting with it are found', async () => {
    // Arrange
    await write('a.md', 'The plan.\n');
    await write('b.md', 'Planning ahead.\n');
    await write('c.md', 'A plane.\n');
    await write('d.md', 'Explained.\n');

    // Act
    const found = await pathsFor('pla');

    // Assert
    expect(found.sort()).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('given notes, when several words are searched, then only the notes holding all of them are found', async () => {
    // Arrange
    await write('both.md', 'Weekly review of the plan.\n');
    await write('one.md', 'Weekly review.\n');

    // Act
    const found = await pathsFor('plan week');

    // Assert
    expect(found).toEqual(['both.md']);
  });

  it('given notes, when a phrase is searched in quotes, then only the words in that order are found, whole', async () => {
    // Arrange
    await write('order.md', 'The weekly plan.\n');
    await write('reversed.md', 'The plan, weekly.\n');
    await write('longer.md', 'The weekly planning.\n');

    // Act
    const found = await pathsFor('"weekly plan"');

    // Assert
    expect(found).toEqual(['order.md']);
  });

  it.each([
    ['a lone quote', '"'],
    ['quotes', '"a" "b'],
    ['AND', 'AND'],
    ['OR', 'plan OR'],
    ['NOT', 'NOT plan'],
    ['NEAR', 'NEAR(plan launch, 2)'],
    ['a star', '*'],
    ['a star after a word', 'pla*'],
    ['a minus', '-plan'],
    ['a column', 'body:plan'],
    ['a caret', '^plan'],
    ['parentheses', '(plan'],
    ['braces', '{title body}:plan'],
    ['a plus', '+plan'],
    ['an apostrophe', "plan's"],
    ['a backslash', 'plan\\'],
  ])('given %s typed, when searched, then the search answers without failing', async (_name, query) => {
    // Arrange
    await write('a.md', 'The plan for the launch.\n');

    // Act
    const found = index.search(query);

    // Assert
    await expect(found).resolves.toMatchObject({ results: expect.any(Array) as unknown });
  });

  it('given words that are operators, when searched, then they are searched as words', async () => {
    // Arrange
    await write('and.md', 'Salt AND pepper.\n');
    await write('or.md', 'Salt or pepper.\n');

    // Act
    const found = await pathsFor('salt and');

    // Assert
    expect(found).toEqual(['and.md']);
  });

  it('given only spaces or punctuation, when searched, then nothing is searched for and nothing found', async () => {
    // Arrange
    await write('a.md', 'Anything.\n');

    // Act
    const found = await index.search('  * - "" ');

    // Assert
    expect(found).toEqual({ results: [], total: 0 });
  });

  it('given notes, when nothing matches, then no result is answered (AF-01)', async () => {
    // Arrange
    await write('a.md', 'The plan.\n');

    // Act
    const found = await index.search('zebra');

    // Assert
    expect(found).toEqual({ results: [], total: 0 });
  });

  it('given notes in a folder, when the folder is searched by name, then its notes are found, without a context match', async () => {
    // Arrange
    await write('Recipes/Soup.md', 'Water and salt.\n');
    await write('Other.md', 'Water.\n');

    // Act
    const found = await index.search('recipes');

    // Assert
    expect(found.results.map(summary)).toEqual([
      { path: 'Recipes/Soup.md', title: 'Soup', context: 'Water and salt.', line: null },
    ]);
  });

  it('given a long note, when searched, then the context is the part around a match, cut with ellipses', async () => {
    // Arrange
    const filler = Array.from({ length: 40 }, (_, n) => `word${String(n)}`).join(' ');
    await write('long.md', `${filler}\n\nThe target is here.\n\n${filler}\n`);

    // Act
    const [result] = (await index.search('target')).results;

    // Assert
    expect(result?.line).toBe(3);
    expect(result?.context.text.startsWith('…')).toBe(true);
    expect(result?.context.text.endsWith('…')).toBe(true);
    expect(shown(result?.context ?? { text: '', matches: [] })).toContain('The [target] is here.');
  });

  it('given many matching notes, when searched with a limit, then the best ones up to it are answered with the total', async () => {
    // Arrange
    for (let n = 0; n < 12; n++) {
      await write(`n${String(n).padStart(2, '0')}.md`, `Plan ${'plan '.repeat(n)}\n`);
    }

    // Act
    const found = await index.search('plan', { limit: 5 });

    // Assert
    expect(found.total).toBe(12);
    expect(found.results.map((result) => result.path)).toEqual(['n11.md', 'n10.md', 'n09.md', 'n08.md', 'n07.md']);
  });

  it('given attachments, other files and notes in hidden folders, when searched, then only shown notes are found', async () => {
    // Arrange
    await write('plan.txt', 'plan');
    await write('.obsidian/plan.md', 'plan');
    await write('.trash/plan.md', 'plan');
    await write('Plan.md', 'plan');

    // Act
    const found = await pathsFor('plan');

    // Assert
    expect(found).toEqual(['Plan.md']);
  });
});

describe('NoteIndex search follows the files (UC-22, UC-17)', () => {
  it('given a note saved again, when searched, then its new text is found and its old text no longer', async () => {
    // Arrange
    await write('a.md', 'The old plan.\n');
    await index.search('old');

    // Act
    await write('a.md', 'The new plan.\n');

    // Assert
    expect(await pathsFor('old')).toEqual([]);
    expect(await pathsFor('new')).toEqual(['a.md']);
  });

  it('given a note renamed and moved, when searched, then it is found at its new path and by its new name', async () => {
    // Arrange
    await write('Inbox/Idea.md', 'A thought.\n');
    await index.search('thought');

    // Act
    await vault.move('Inbox/Idea.md', 'Projects/Plan.md');

    // Assert
    expect(await pathsFor('thought')).toEqual(['Projects/Plan.md']);
    expect(await pathsFor('idea')).toEqual([]);
    expect(await pathsFor('plan projects')).toEqual(['Projects/Plan.md']);
  });

  it('given a note deleted, when searched, then it is not found', async () => {
    // Arrange
    await write('a.md', 'The plan.\n');
    await index.search('plan');

    // Act
    await vault.delete('a.md');

    // Assert
    expect(await pathsFor('plan')).toEqual([]);
  });

  it('given notes another app changed, added and removed, when the index is refreshed, then searches follow the files', async () => {
    // Arrange
    await write('changed.md', 'Before.\n');
    await write('removed.md', 'Gone soon.\n');
    await index.search('before');
    clock.advance(1000);

    // Act: another app writes to the vault folder, which reports nothing.
    await raw.write('changed.md', encoder.encode('After.\n'));
    await raw.write('added.md', encoder.encode('After too.\n'));
    await raw.delete('removed.md');
    await index.refresh();

    // Assert
    expect((await pathsFor('after')).sort()).toEqual(['added.md', 'changed.md']);
    expect(await pathsFor('before')).toEqual([]);
    expect(await pathsFor('gone')).toEqual([]);
  });

  it('given an index kept from an earlier run, when opened again, then searches answer from it and what changed since', async () => {
    // Arrange
    await write('kept.md', 'Kept plan.\n');
    await index.search('plan');
    clock.advance(1000);
    await raw.write('later.md', encoder.encode('Later plan.\n'));

    // Act
    const reopened = new NoteIndex({ vault: raw, store });
    const found = (await reopened.search('plan')).results.map((result) => result.path);

    // Assert
    expect(found.sort()).toEqual(['kept.md', 'later.md']);
  });

  it('given rows that no longer match the files, when the index is rebuilt, then searches answer what the files say (FR-NO-19)', async () => {
    // Arrange
    await write('a.md', 'The plan. #work\n');
    await index.search('plan');
    await store.db.update(noteText).set({ body: 'Tampered.' });
    await store.db.update(noteTag).set({ tag: 'tampered' });

    // Act
    await index.rebuild();

    // Assert
    expect(await pathsFor('plan')).toEqual(['a.md']);
    expect(await pathsFor('tampered')).toEqual([]);
    expect(await index.tags()).toEqual([{ tag: 'work', notes: 1 }]);
  });

  it('given an index, when cleared, then it holds no text or tag until it is used again', async () => {
    // Arrange
    await write('a.md', 'The plan. #work\n');
    await index.search('plan');

    // Act
    await index.clear();

    // Assert
    expect(await store.db.select().from(noteText)).toEqual([]);
    expect(await store.db.select().from(noteTag)).toEqual([]);
    expect(await pathsFor('plan')).toEqual(['a.md']);
  });
});

describe('NoteIndex tags (UC-22, FR-NO-13)', () => {
  it('given notes with tags in several cases, when the tags are listed, then each is once, lowercased, with its notes counted', async () => {
    // Arrange
    await write('a.md', '#Work and #idea\n');
    await write('b.md', '#WORK #work/plan\n');
    await write('c.md', 'No tag, `#code` and # heading\n');

    // Act
    const tags = await index.tags();

    // Assert
    expect(tags).toEqual([
      { tag: 'idea', notes: 1 },
      { tag: 'work', notes: 2 },
      { tag: 'work/plan', notes: 1 },
    ]);
  });

  it('given notes with a tag, when it is picked in any case, then those notes and those with tags nested under it are listed, each with the line of its tag', async () => {
    // Arrange
    await write('b.md', 'Intro.\n\nSee #Work/Plan here.\n');
    await write('a.md', 'Some #work to do.\n');
    await write('c.md', 'A #workshop.\n');

    // Act
    const found = await index.search('', { tag: '#WORK' });

    // Assert
    expect(found.total).toBe(2);
    expect(found.results.map(summary)).toEqual([
      { path: 'a.md', title: 'a', context: 'Some [#work] to do.', line: 1 },
      { path: 'b.md', title: 'b', context: 'See [#Work/Plan] here.', line: 3 },
    ]);
  });

  it('given a tag that is only a #, when picked alone, then nothing is searched for', async () => {
    // Arrange
    await write('a.md', '#work\n');

    // Act
    const found = await index.search(' ', { tag: ' # ' });

    // Assert
    expect(found).toEqual({ results: [], total: 0 });
  });

  it('given a tag and words, when searched, then only the notes with both are found', async () => {
    // Arrange
    await write('a.md', 'The plan. #work\n');
    await write('b.md', 'The plan.\n');
    await write('c.md', 'Other. #work\n');

    // Act
    const found = await pathsFor('plan', { tag: 'work' });

    // Assert
    expect(found).toEqual(['a.md']);
  });

  it('given a tag no note has, when picked, then nothing is found (AF-01)', async () => {
    // Arrange
    await write('a.md', '#work\n');

    // Act
    const found = await index.search('', { tag: 'gone' });

    // Assert
    expect(found).toEqual({ results: [], total: 0 });
  });

  it('given a note whose tags change or that is deleted, when the tags are listed, then they follow it', async () => {
    // Arrange
    await write('a.md', '#old\n');
    await write('b.md', '#kept\n');
    await index.tags();

    // Act
    await write('a.md', '#new\n');
    await vault.delete('b.md');

    // Assert
    expect(await index.tags()).toEqual([{ tag: 'new', notes: 1 }]);
  });
});

describe('NoteIndex search speed (NFR-02)', () => {
  it('given 10,000 notes, when searched, then the results come within 500 ms', async () => {
    // Arrange: the notes' text put in the index directly, as indexing them would.
    const words = 'plan week project idea review budget design garden river window paper lamp'.split(' ');
    const rows = Array.from({ length: 10_000 }, (_, n) => ({
      path: `F${String(n % 50)}/N${String(n)}.md`,
      title: `N${String(n)}`,
      folder: `F${String(n % 50)}`,
      body: `plan ${Array.from({ length: 200 }, (_, w) => words[(n * 7 + w * 3) % words.length]).join(' ')}`,
    }));
    for (let start = 0; start < rows.length; start += 100) {
      await store.db.insert(noteText).values(rows.slice(start, start + 100));
    }
    await index.search('warm up');

    // Act
    const started = performance.now();
    const found = await index.search('pla');
    const elapsed = performance.now() - started;

    // Assert
    expect(found.total).toBe(10_000);
    expect(found.results).toHaveLength(50);
    expect(elapsed).toBeLessThan(500);
  });
});
