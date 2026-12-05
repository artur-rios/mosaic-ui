import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import { noteLink, noteLinkFile } from '../storage/schema';
import type { VaultStore } from '../storage/vault-store';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { describeVaultStoreContract } from '../testing/vault-store-contract';
import { NoteIndex, watchedVault } from './note-index';

const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let clock: FakeClock;
let raw: MemoryVaultStore;
let vault: VaultStore;
let index: NoteIndex;

function indexOver(options: { schedule?: (run: () => void) => void } = {}): NoteIndex {
  return new NoteIndex({ vault: raw, store, ...options });
}

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));
  raw = new MemoryVaultStore(clock);
  index = indexOver();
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

/** The notes linking to `path`, each with its links' lines and contexts. */
async function backlinksOf(path: string) {
  return (await index.backlinks(path)).map((backlink) => ({
    source: backlink.source,
    lines: backlink.links.map((link) => `${String(link.context.line)}: ${link.context.text}`),
  }));
}

describeVaultStoreContract('watchedVault', () =>
  Promise.resolve(watchedVault(new MemoryVaultStore(), () => undefined)),
);

describe('watchedVault (UC-21 step 2)', () => {
  it('given a vault, when files are written, moved and deleted, then each change says the paths it touched', async () => {
    // Arrange
    const reported: string[][] = [];
    const watched = watchedVault(new MemoryVaultStore(), (paths) => {
      reported.push([...paths]);
    });

    // Act
    await watched.write('a.md', encoder.encode('a'));
    await watched.move('a.md', 'b/a.md');
    await watched.delete('b/a.md');
    await watched.delete('gone.md');
    await watched.makeFolder('c');
    await watched.removeFolder('c');
    await watched.list();
    await watched.stat('x.md');

    // Assert
    expect(reported).toEqual([['a.md'], ['a.md', 'b/a.md'], ['b/a.md']]);
  });

  it('given a write that fails, when made, then nothing is reported', async () => {
    // Arrange
    const onChange = vi.fn();
    const watched = watchedVault(new MemoryVaultStore(), onChange);
    await watched.write('a', encoder.encode('file'));

    // Act
    const writing = watched.write('a/b.md', encoder.encode('x'));

    // Assert
    await expect(writing).rejects.toThrow();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('NoteIndex (UC-21, FR-NO-11, FR-NO-12, FR-NO-19)', () => {
  it('given notes and no index yet, when backlinks are asked, then the index is built from the files and answers them with context (FR-NO-19)', async () => {
    // Arrange
    await raw.write('Idea.md', encoder.encode('# Idea\n'));
    await raw.write('Index.md', encoder.encode('# Index\n\nSee [[Idea|the idea]] and [it](Idea.md).\n'));
    await raw.write('Daily/Today.md', encoder.encode('- [[idea#Plan]]\n- ![[Idea]]\n'));

    // Act
    const backlinks = await backlinksOf('Idea.md');

    // Assert
    expect(backlinks).toEqual([
      { source: 'Daily/Today.md', lines: ['1: - [[idea#Plan]]', '2: - ![[Idea]]'] },
      {
        source: 'Index.md',
        lines: ['3: See [[Idea|the idea]] and [it](Idea.md).', '3: See [[Idea|the idea]] and [it](Idea.md).'],
      },
    ]);
    expect(await store.db.select().from(noteLinkFile)).toHaveLength(3);
  });

  it('given backlinks, when read, then each link says whether it embeds, its heading and its alias, and where it is in its context', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', 'x ![[Idea#Plan|the plan]] y\n');

    // Act
    const [backlink] = await index.backlinks('Idea.md');

    // Assert
    expect(backlink?.links).toEqual([
      {
        embed: true,
        subpath: '#Plan',
        display: 'the plan',
        context: { line: 1, text: 'x ![[Idea#Plan|the plan]] y', start: 2, end: 25 },
      },
    ]);
  });

  it('given a note saved, when its links are read, then each is answered with the file it leads to, or none', async () => {
    // Arrange
    await write('Projects/Idea.md', '');
    await write('Index.md', 'One [[Idea]], two [[Later#Soon]]\n\n![[photo.png]]\n');

    // Act
    const links = await index.linksOf('Index.md');

    // Assert
    expect(links.map(({ path, subpath, embed, target, line }) => ({ path, subpath, embed, target, line }))).toEqual([
      { path: 'Idea', subpath: null, embed: false, target: 'Projects/Idea.md', line: 1 },
      { path: 'Later', subpath: '#Soon', embed: false, target: null, line: 1 },
      { path: 'photo.png', subpath: null, embed: true, target: null, line: 3 },
    ]);
  });

  it('given a link to a note that does not exist, when the note is created, then it has the backlink (AF-01)', async () => {
    // Arrange
    await write('Index.md', 'See [[Later]].\n');
    expect(await backlinksOf('Later.md')).toEqual([]);

    // Act
    await write('Later.md', '');

    // Assert
    expect(await backlinksOf('Later.md')).toEqual([{ source: 'Index.md', lines: ['1: See [[Later]].'] }]);
    expect((await store.db.select().from(noteLink))[0]?.toPath).toBe('Later.md');
  });

  it('given a linked note, when it is renamed and moved, then the links follow it where they still lead to it', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]] and [[Plan]]\n');

    // Act
    await vault.move('Idea.md', 'Projects/Idea.md');
    const afterMove = await backlinksOf('Projects/Idea.md');
    await vault.move('Projects/Idea.md', 'Projects/Plan.md');

    // Assert
    expect(afterMove).toEqual([{ source: 'Index.md', lines: ['1: [[Idea]] and [[Plan]]'] }]);
    expect(await backlinksOf('Projects/Idea.md')).toEqual([]);
    expect(await backlinksOf('Projects/Plan.md')).toEqual([
      { source: 'Index.md', lines: ['1: [[Idea]] and [[Plan]]'] },
    ]);
  });

  it('given two notes of one name, when the one a link leads to is deleted, then the link leads to the other', async () => {
    // Arrange
    await write('Plan.md', '');
    await write('Archive/Plan.md', '');
    await write('Index.md', '[[Plan]]\n');
    expect(await backlinksOf('Plan.md')).toHaveLength(1);

    // Act
    await vault.delete('Plan.md');

    // Assert
    expect(await backlinksOf('Plan.md')).toEqual([]);
    expect(await backlinksOf('Archive/Plan.md')).toEqual([{ source: 'Index.md', lines: ['1: [[Plan]]'] }]);
  });

  it('given a link by name, when a note of that name arrives beside the linking note, then the link leads to it', async () => {
    // Arrange
    await write('Archive/Plan.md', '');
    await write('Projects/Today.md', '[[Plan]]\n');

    // Act
    await write('Projects/Plan.md', '');

    // Assert
    expect(await backlinksOf('Archive/Plan.md')).toEqual([]);
    expect(await backlinksOf('Projects/Plan.md')).toEqual([{ source: 'Projects/Today.md', lines: ['1: [[Plan]]'] }]);
  });

  it('given a note with a relative link, when the note moves, then its links are resolved from where it is now', async () => {
    // Arrange
    await write('Plan.md', '');
    await write('A/Plan.md', '');
    await write('A/B/Today.md', '[x](../Plan.md)\n');
    expect(await backlinksOf('A/Plan.md')).toHaveLength(1);

    // Act
    await vault.move('A/B/Today.md', 'A/Today.md');

    // Assert
    expect(await backlinksOf('A/Plan.md')).toEqual([]);
    expect(await backlinksOf('Plan.md')).toEqual([{ source: 'A/Today.md', lines: ['1: [x](../Plan.md)'] }]);
  });

  it('given a link edited away, when the note is saved again, then the target loses the backlink', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    expect(await backlinksOf('Idea.md')).toHaveLength(1);

    // Act
    await write('Index.md', 'no link\n');

    // Assert
    expect(await backlinksOf('Idea.md')).toEqual([]);
  });

  it('given a note another app changed, when the index is refreshed, then its links are read again; unchanged files are not read', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', 'nothing yet\n');
    expect(await backlinksOf('Idea.md')).toEqual([]);
    clock.advance(1000);
    await raw.write('Index.md', encoder.encode('[[Idea]]\n'));
    await raw.write('Other.md', encoder.encode('[[Idea]] too\n'));
    const read = vi.spyOn(raw, 'read');

    // Act
    await index.refresh();

    // Assert
    expect(read.mock.calls.map(([path]) => path).sort()).toEqual(['Index.md', 'Other.md']);
    expect((await backlinksOf('Idea.md')).map((backlink) => backlink.source)).toEqual(['Index.md', 'Other.md']);
  });

  it('given an index kept from an earlier run, when opened again, then unchanged notes are not read and files another app removed are dropped', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    await write('Gone.md', '[[Idea]]\n');
    await index.backlinks('Idea.md');
    await raw.delete('Gone.md');
    const read = vi.spyOn(raw, 'read');

    // Act
    const backlinks = await indexOver().backlinks('Idea.md');

    // Assert
    expect(backlinks.map((backlink) => backlink.source)).toEqual(['Index.md']);
    expect(read.mock.calls.map(([path]) => path)).toEqual(['Index.md']);
    expect((await store.db.select().from(noteLinkFile)).map((row) => row.path).sort()).toEqual(['Idea.md', 'Index.md']);
  });

  it('given rows that no longer match the files, when the index is rebuilt, then it holds what the files say (FR-NO-19)', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    await index.backlinks('Idea.md');
    await store.db.delete(noteLink);

    // Act
    await index.rebuild();

    // Assert
    expect(await backlinksOf('Idea.md')).toEqual([{ source: 'Index.md', lines: ['1: [[Idea]]'] }]);
  });

  it('given links in code and notes in hidden folders, when indexed, then neither counts', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Code.md', '`[[Idea]]`\n\n```\n[[Idea]]\n```\n');
    await write('.obsidian/x.md', '[[Idea]]\n');

    // Act
    const backlinks = await backlinksOf('Idea.md');

    // Assert
    expect(backlinks).toEqual([]);
    expect((await store.db.select().from(noteLinkFile)).map((row) => row.path).sort()).toEqual(['Code.md', 'Idea.md']);
  });

  it('given a linking note gone since it was indexed, when backlinks are read, then it is left out', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    await index.backlinks('Idea.md');
    await raw.delete('Index.md');

    // Act
    const backlinks = await index.backlinks('Idea.md');

    // Assert
    expect(backlinks).toEqual([]);
  });

  it('given a note that is gone, when its links are read, then there are none', async () => {
    // Act
    const links = await index.linksOf('Gone.md');

    // Assert
    expect(links).toEqual([]);
  });

  it('given a scheduler, when a change is reported, then it is indexed in the background and listeners hear its paths', async () => {
    // Arrange
    const runs: (() => void)[] = [];
    index = indexOver({ schedule: (run) => runs.push(run) });
    await index.backlinks('Idea.md');
    const heard: string[][] = [];
    const stop = index.onChange((paths) => heard.push([...paths]));

    // Act
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    expect(runs).toHaveLength(1);
    runs[0]?.();
    await index.idle();
    stop();
    await write('Other.md', '');
    runs[1]?.();
    await index.idle();

    // Assert
    expect(heard).toEqual([['Idea.md', 'Index.md']]);
    expect((await store.db.select().from(noteLink)).map((row) => row.toPath)).toEqual(['Idea.md']);
  });

  it('given links by name, when the notes holding links named like a file are asked, then those notes are answered', async () => {
    // Arrange
    await write('Index.md', '[[Projects/Idea]] [[Plan]]\n');
    await write('Other.md', '[x](./idea.md)\n');
    await write('Third.md', '[[Ideas]]\n');

    // Act
    const sources = await index.sourcesNamed(['idea.md', 'idea']);

    // Assert
    expect(sources).toEqual(['Index.md', 'Other.md']);
  });

  it('given an index, when cleared, then it holds nothing until it is used again', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    await index.backlinks('Idea.md');

    // Act
    await index.clear();

    // Assert
    expect(await store.db.select().from(noteLink)).toEqual([]);
    expect(await store.db.select().from(noteLinkFile)).toEqual([]);
    expect(await backlinksOf('Idea.md')).toHaveLength(1);
  });

  it('given a failure while indexing, when asked again, then the index is read again from the files', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', '[[Idea]]\n');
    const list = vi.spyOn(raw, 'list').mockRejectedValueOnce(new Error('the folder is gone'));

    // Act
    const failed = index.backlinks('Idea.md');

    // Assert
    await expect(failed).rejects.toThrow('the folder is gone');
    list.mockRestore();
    expect(await backlinksOf('Idea.md')).toHaveLength(1);
  });

  it('given many links, when indexed, then every one is kept', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('Index.md', Array.from({ length: 450 }, (_, n) => `[[Idea]] ${String(n)}`).join('\n'));

    // Act
    const [backlink] = await index.backlinks('Idea.md');

    // Assert
    expect(backlink?.links).toHaveLength(450);
    expect(await store.db.select().from(noteLink)).toHaveLength(450);
  });

  it('given the vault, when its link targets are asked, then they are the shown files', async () => {
    // Arrange
    await write('Idea.md', '');
    await write('.hidden/x.md', '');

    // Act
    const targets = await index.targets();

    // Assert
    expect(targets.files()).toEqual(['Idea.md']);
  });
});
