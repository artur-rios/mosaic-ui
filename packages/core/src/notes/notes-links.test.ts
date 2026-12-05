import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import type { VaultStore } from '../storage/vault-store';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { LinkIndex, watchedVault } from './link-index';
import { noteForLink, Notes } from './notes';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let raw: MemoryVaultStore;
let vault: VaultStore;
let links: LinkIndex;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  raw = new MemoryVaultStore();
  links = new LinkIndex({ vault: raw, store });
  vault = watchedVault(raw, (paths) => {
    links.changed(paths);
  });
  items = new RecordStoreSyncItems(store, { vault });
  const key = await randomKey();
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, key]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    links: () => Promise.resolve(links),
  });
});

afterEach(() => {
  close();
});

async function note(path: string, text: string): Promise<void> {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

describe('noteForLink (UC-21 AF-01)', () => {
  const cases: { path: string; source: string; expected: ReturnType<typeof noteForLink> }[] = [
    { path: 'Later', source: 'Projects/Index.md', expected: { folder: '', name: 'Later' } },
    { path: 'Later.md', source: 'Index.md', expected: { folder: '', name: 'Later' } },
    { path: 'Work/Plans/Later', source: 'Index.md', expected: { folder: 'Work/Plans', name: 'Later' } },
    { path: '/Work/Later', source: 'Projects/Index.md', expected: { folder: 'Work', name: 'Later' } },
    { path: './Later', source: 'Projects/Index.md', expected: { folder: 'Projects', name: 'Later' } },
    { path: '../Later', source: 'Projects/A/Index.md', expected: { folder: 'Projects', name: 'Later' } },
    { path: 'Version 1.2', source: 'Index.md', expected: { folder: '', name: 'Version 1.2' } },
    { path: '../Later', source: 'Index.md', expected: null },
    { path: 'photo.PNG', source: 'Index.md', expected: null },
    { path: 'Folder/', source: 'Index.md', expected: null },
    { path: '', source: 'Index.md', expected: null },
  ];

  it.each(cases)(
    'given a link to $path from $source, when its note is placed, then it is $expected',
    ({ path, source, expected }) => {
      // Act
      const placed = noteForLink(path, source);

      // Assert
      expect(placed).toEqual(expected);
    },
  );
});

describe('Notes links (UC-21)', () => {
  it('given notes linking each other, when a note is saved, then its links and the target’s backlinks follow (main flow)', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n\n## Plan\n');
    await note('Index.md', 'See [[Idea#Plan|the plan]] and [[Later]].\n');

    // Act
    const outgoing = await notes.links('Index.md');
    const backlinks = await notes.backlinks('Idea.md');

    // Assert
    expect(outgoing.map((link) => link.target)).toEqual(['Idea.md', null]);
    expect(backlinks).toEqual([
      {
        source: 'Index.md',
        links: [
          {
            embed: false,
            subpath: '#Plan',
            display: 'the plan',
            context: { line: 1, text: 'See [[Idea#Plan|the plan]] and [[Later]].', start: 4, end: 26 },
          },
        ],
      },
    ]);
  });

  it('given a note that arrives from another device, when stored, then it is among the backlinks of the note it links to', async () => {
    // Arrange
    await note('Idea.md', '');
    const heard: string[][] = [];
    await notes.onLinksChanged((paths) => heard.push([...paths]));

    // Act: the engine stores another device's note as it does after a download.
    await items.put({
      itemId: 'd4444444-0000-4000-8000-000000000000',
      kind: 'note',
      contentKeyId: PERSONAL,
      name: 'From B.md',
      body: encoder.encode('Written on B: [[Idea]]\n'),
      trashedAt: null,
      revision: '1',
      base: null,
      pending: false,
      changedAt: new Date(),
      rejection: null,
      failure: null,
    });

    // Assert
    expect((await notes.backlinks('Idea.md')).map((backlink) => backlink.source)).toEqual(['From B.md']);
    expect(heard.flat()).toContain('From B.md');
  });

  it('given a note, when its headings and the vault’s link targets are asked, then they are answered', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n## Plan\n');

    // Act
    const headings = await notes.headings('Idea.md');
    const targets = await notes.linkTargets();

    // Assert
    expect(headings.map((heading) => heading.text)).toEqual(['Idea', 'Plan']);
    expect(targets.files()).toEqual(['Idea.md']);
  });

  it('given an index out of step with the files, when the links are rebuilt, then they match the files again (FR-NO-19)', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', '[[Idea]]\n');
    await links.clear();

    // Act
    await notes.rebuildLinks();

    // Assert
    expect((await notes.backlinks('Idea.md')).map((backlink) => backlink.source)).toEqual(['Index.md']);
  });

  it('given no link index, when links are asked, then it says so; the link targets come from the folder', async () => {
    // Arrange
    await raw.write('Idea.md', encoder.encode(''));
    await raw.write('.obsidian/app.json', encoder.encode('{}'));
    const unindexed = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: engine,
      settings: () => Promise.resolve(store),
    });

    // Act
    const backlinks = unindexed.backlinks('Idea.md');

    // Assert
    await expect(backlinks).rejects.toMatchObject({ code: 'link-index-unavailable' });
    await expect(unindexed.links('Idea.md')).rejects.toMatchObject({ code: 'link-index-unavailable' });
    await expect(unindexed.onLinksChanged(() => undefined)).rejects.toMatchObject({ code: 'link-index-unavailable' });
    expect((await unindexed.linkTargets()).files()).toEqual(['Idea.md']);
  });
});
