import { describe, expect, it } from 'vitest';

import {
  applyLinkEdits,
  CONTEXT_REACH,
  fencedBlocks,
  fileNameKeys,
  linkContext,
  linkEdits,
  linkNameKey,
  LinkTargets,
  linkText,
  parseAddressLinks,
  parseLinks,
  type NoteLink,
} from './links';

/** The parts of a link a reader of the table compares. */
function summary(link: NoteLink) {
  return {
    syntax: link.syntax,
    embed: link.embed,
    path: link.path,
    subpath: link.subpath,
    display: link.display,
  };
}

describe('parseLinks', () => {
  const cases: { name: string; text: string; expected: ReturnType<typeof summary>[] }[] = [
    {
      name: 'a wikilink',
      text: 'See [[Idea]].',
      expected: [{ syntax: 'wikilink', embed: false, path: 'Idea', subpath: null, display: null }],
    },
    {
      name: 'a wikilink with an alias',
      text: '[[Projects/Idea|the idea]]',
      expected: [{ syntax: 'wikilink', embed: false, path: 'Projects/Idea', subpath: null, display: 'the idea' }],
    },
    {
      name: 'a wikilink to a heading, with an alias',
      text: '[[Idea#Next steps|next]]',
      expected: [{ syntax: 'wikilink', embed: false, path: 'Idea', subpath: '#Next steps', display: 'next' }],
    },
    {
      name: 'a wikilink to a block',
      text: '[[Idea#^b12]]',
      expected: [{ syntax: 'wikilink', embed: false, path: 'Idea', subpath: '#^b12', display: null }],
    },
    {
      name: 'an embed',
      text: '![[photo.png]] and ![[Diagram.excalidraw|300]]',
      expected: [
        { syntax: 'wikilink', embed: true, path: 'photo.png', subpath: null, display: null },
        { syntax: 'wikilink', embed: true, path: 'Diagram.excalidraw', subpath: null, display: '300' },
      ],
    },
    {
      name: 'a wikilink in a table, its pipe escaped',
      text: '| a | [[Idea\\|alias]] |',
      expected: [{ syntax: 'wikilink', embed: false, path: 'Idea', subpath: null, display: 'alias' }],
    },
    {
      name: 'a link to a heading of the same note',
      text: '[[#Heading]]',
      expected: [{ syntax: 'wikilink', embed: false, path: '', subpath: '#Heading', display: null }],
    },
    {
      name: 'a Markdown link with spaces encoded',
      text: '[the idea](Projects/My%20Idea.md)',
      expected: [{ syntax: 'markdown', embed: false, path: 'Projects/My Idea.md', subpath: null, display: 'the idea' }],
    },
    {
      name: 'a Markdown link in angle brackets, to a heading, with a title',
      text: '[x](<My Idea.md#Part two> "Title")',
      expected: [{ syntax: 'markdown', embed: false, path: 'My Idea.md', subpath: '#Part two', display: 'x' }],
    },
    {
      name: 'a Markdown image with parentheses in its path',
      text: '![chart](img/chart%20(1).png)',
      expected: [{ syntax: 'markdown', embed: true, path: 'img/chart (1).png', subpath: null, display: 'chart' }],
    },
    {
      name: 'a Markdown link with its path malformed in its encoding',
      text: '[x](100%.md)',
      expected: [{ syntax: 'markdown', embed: false, path: '100%.md', subpath: null, display: 'x' }],
    },
  ];

  for (const { name, text, expected } of cases) {
    it(`given ${name}, when parsed, then answers its parts`, () => {
      // Act
      const links = parseLinks(text);

      // Assert
      expect(links.map(summary)).toEqual(expected);
    });
  }

  it('given a link, when parsed, then the path range is where its path is written', () => {
    // Arrange
    const text = 'a [[Projects/Idea#h|x]] b [y](My%20Idea.md) ![[p.png]]';

    // Act
    const links = parseLinks(text);

    // Assert
    expect(links.map((link) => text.slice(link.pathStart, link.pathEnd))).toEqual([
      'Projects/Idea',
      'My%20Idea.md',
      'p.png',
    ]);
    expect(links.map((link) => text.slice(link.start, link.end))).toEqual([
      '[[Projects/Idea#h|x]]',
      '[y](My%20Idea.md)',
      '![[p.png]]',
    ]);
  });

  const ignored: { name: string; text: string }[] = [
    { name: 'a fenced code block', text: '```md\n[[Idea]] [x](Idea.md)\n```\n' },
    { name: 'a fenced code block of tildes, unclosed', text: 'a\n~~~\n[[Idea]]\n' },
    { name: 'inline code', text: 'use `[[Idea]]` or ``[x](Idea.md)``' },
    { name: 'an Obsidian comment', text: '%% [[Idea]]\n[x](Idea.md) %%' },
    { name: 'escaped brackets', text: '\\[[Idea]] and \\[x](Idea.md)' },
    { name: 'web and mail addresses', text: '[site](https://example.com/a.md) [m](mailto:a@b.c) [o](obsidian://open)' },
    { name: 'a link that is not closed', text: '[[Idea and [x](Idea.md' },
  ];

  for (const { name, text } of ignored) {
    it(`given a link in ${name}, when parsed, then it is not a link`, () => {
      // Act
      const links = parseLinks(text);

      // Assert
      expect(links).toEqual([]);
    });
  }

  it('given a fence that closes and text after it, when parsed, then the links after it are found', () => {
    // Act
    const links = parseLinks('```\n[[In]]\n```\n[[Out]] `x` [[Too]]');

    // Assert
    expect(links.map((link) => link.path)).toEqual(['Out', 'Too']);
  });

  it('given an escaped embed mark, when parsed, then it is a link, not an embed', () => {
    // Act
    const [link] = parseLinks('\\![[Idea]]');

    // Assert
    expect(link).toMatchObject({ embed: false, path: 'Idea' });
  });
});

describe('parseAddressLinks (UC-37)', () => {
  it('given links to addresses, notes and code, when read, then only the Markdown links to addresses are answered', () => {
    // Arrange
    const id = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const text = [
      `- [Buy \\[paint\\]](mosaic://task/${id})`,
      '[site](<https://example.com/a b>) and [[Note]] and [note](Note.md)',
      `\`[code](mosaic://task/${id})\``,
      '```',
      `[fenced](mosaic://task/${id})`,
      '```',
    ].join('\n');

    // Act
    const links = parseAddressLinks(text).map(({ start, end, address }) => [text.slice(start, end), address]);

    // Assert
    expect(links).toEqual([
      [`[Buy \\[paint\\]](mosaic://task/${id})`, `mosaic://task/${id}`],
      ['[site](<https://example.com/a b>)', 'https://example.com/a b'],
    ]);
  });
});

describe('LinkTargets.resolve', () => {
  const vault = new LinkTargets([
    'Idea.md',
    'Projects/Idea.md',
    'Projects/Plan.md',
    'Projects/Sub/Plan.md',
    'Archive/Old/Plan.md',
    'Archive/Plan 2.md',
    'Daily/2027-01-14.md',
    'img/photo.png',
    'Café.md',
  ]);

  const cases: { name: string; path: string; source: string; expected: string | null }[] = [
    { name: 'a name in the vault once', path: '2027-01-14', source: 'Idea.md', expected: 'Daily/2027-01-14.md' },
    { name: 'a name with its .md', path: '2027-01-14.md', source: 'Idea.md', expected: 'Daily/2027-01-14.md' },
    { name: 'a name in another case', path: 'idea', source: 'Daily/2027-01-14.md', expected: 'Idea.md' },
    { name: 'a name in decomposed form', path: 'Café', source: 'Idea.md', expected: 'Café.md' },
    { name: 'a name at the top, from a folder', path: 'Idea', source: 'Projects/Plan.md', expected: 'Idea.md' },
    {
      name: "a name in the source's folder",
      path: 'Plan',
      source: 'Projects/Idea.md',
      expected: 'Projects/Plan.md',
    },
    {
      name: "a name only under the source's folder",
      path: 'Plan',
      source: 'Archive/Plan 2.md',
      expected: 'Archive/Old/Plan.md',
    },
    { name: 'a name elsewhere: the shortest path', path: 'Plan', source: 'Idea.md', expected: 'Projects/Plan.md' },
    { name: 'a path from the top', path: 'Projects/Sub/Plan', source: 'Idea.md', expected: 'Projects/Sub/Plan.md' },
    { name: 'the end of a path', path: 'Sub/Plan', source: 'Idea.md', expected: 'Projects/Sub/Plan.md' },
    {
      name: 'a path from the source',
      path: './Sub/Plan.md',
      source: 'Projects/Idea.md',
      expected: 'Projects/Sub/Plan.md',
    },
    { name: 'a path up from the source', path: '../Idea.md', source: 'Projects/Plan.md', expected: 'Idea.md' },
    { name: 'a path out of the vault', path: '../../Idea.md', source: 'Projects/Plan.md', expected: null },
    {
      name: 'a path from the vault root',
      path: '/Projects/Plan.md',
      source: 'Archive/Plan 2.md',
      expected: 'Projects/Plan.md',
    },
    {
      name: 'a path joined to the source folder',
      path: 'Sub/Plan.md',
      source: 'Projects/Idea.md',
      expected: 'Projects/Sub/Plan.md',
    },
    { name: 'an attachment by its name', path: 'photo.png', source: 'Idea.md', expected: 'img/photo.png' },
    { name: 'an attachment without its extension', path: 'photo', source: 'Idea.md', expected: null },
    { name: 'a missing note', path: 'Nowhere', source: 'Idea.md', expected: null },
    { name: 'the same note', path: '', source: 'Idea.md', expected: null },
  ];

  for (const { name, path, source, expected } of cases) {
    it(`given ${name}, when resolved, then answers ${String(expected)}`, () => {
      // Act
      const target = vault.resolve(path, source);

      // Assert
      expect(target).toBe(expected);
    });
  }
});

/** The edits that keep `text`'s links working once `moves` (before → after) are made in `files`. */
function rewrite(text: string, files: string[], moves: Record<string, string>, source = 'Linking.md'): string {
  const moved = new Map(Object.entries(moves));
  const after = files.map((path) => moved.get(path) ?? path);
  const edits = linkEdits({
    text,
    source: { before: source, after: moved.get(source) ?? source },
    before: new LinkTargets(files),
    after: new LinkTargets(after),
    moved,
  });
  return applyLinkEdits(text, edits);
}

describe('linkEdits', () => {
  const files = ['Linking.md', 'Idea.md', 'Projects/Plan.md', 'Projects/My Plan.md', 'img/photo.png', 'Other/Idea.md'];

  const cases: { name: string; text: string; moves: Record<string, string>; expected: string }[] = [
    {
      name: 'a renamed note linked by name',
      text: 'See [[Plan]] now.',
      moves: { 'Projects/Plan.md': 'Projects/Roadmap.md' },
      expected: 'See [[Roadmap]] now.',
    },
    {
      name: 'an alias and a heading',
      text: '[[Plan#Goals|goals]] and [[Plan#^b1]]',
      moves: { 'Projects/Plan.md': 'Projects/Roadmap.md' },
      expected: '[[Roadmap#Goals|goals]] and [[Roadmap#^b1]]',
    },
    {
      name: 'a moved note linked by name, still the only one',
      text: '[[Plan]]',
      moves: { 'Projects/Plan.md': 'Archive/Plan.md' },
      expected: '[[Plan]]',
    },
    {
      name: 'a note linked by its path',
      text: '[[Projects/Plan|p]]',
      moves: { 'Projects/Plan.md': 'Archive/2027/Plan.md' },
      expected: '[[Archive/2027/Plan|p]]',
    },
    {
      name: 'a note moved where its name is no longer unique',
      text: '[[Idea]]',
      moves: { 'Idea.md': 'Projects/Idea.md' },
      expected: '[[Projects/Idea]]',
    },
    {
      name: 'an embed with its extension',
      text: '![[photo.png|200]]',
      moves: { 'img/photo.png': 'img/sunset.png' },
      expected: '![[sunset.png|200]]',
    },
    {
      name: 'a table link with its pipe escaped',
      text: '| [[Plan\\|p]] |',
      moves: { 'Projects/Plan.md': 'Projects/Road map.md' },
      expected: '| [[Road map\\|p]] |',
    },
    {
      name: 'a link with its .md',
      text: '[[Plan.md]]',
      moves: { 'Projects/Plan.md': 'Projects/Goal.md' },
      expected: '[[Goal.md]]',
    },
    {
      name: 'a Markdown link, encoding the new name',
      text: '[the plan](Projects/Plan.md#Goals "t")',
      moves: { 'Projects/Plan.md': 'Projects/Road map (v2).md' },
      expected: '[the plan](Projects/Road%20map%20%28v2%29.md#Goals "t")',
    },
    {
      name: 'a Markdown image renamed with accents',
      text: '![sun](img/photo.png)',
      moves: { 'img/photo.png': 'img/Été.png' },
      expected: '![sun](img/Été.png)',
    },
    {
      name: 'a Markdown link in angle brackets',
      text: '[x](<Projects/Plan.md>)',
      moves: { 'Projects/Plan.md': 'New folder/Plan.md' },
      expected: '[x](<New folder/Plan.md>)',
    },
    {
      name: 'a name with a percent sign',
      text: '[x](Projects/Plan.md)',
      moves: { 'Projects/Plan.md': 'Projects/Plan 100%.md' },
      expected: '[x](Projects/Plan%20100%25.md)',
    },
    {
      name: 'a percent-encoded Markdown link',
      text: '[x](Projects/My%20Plan.md)',
      moves: { 'Projects/My Plan.md': 'Projects/My Été plan.md' },
      expected: '[x](Projects/My%20%C3%89t%C3%A9%20plan.md)',
    },
    {
      name: 'links in code',
      text: '```\n[[Plan]]\n```\n`[[Plan]]` [[Plan]]',
      moves: { 'Projects/Plan.md': 'Projects/Goal.md' },
      expected: '```\n[[Plan]]\n```\n`[[Plan]]` [[Goal]]',
    },
    {
      name: 'a missing link and links to other notes',
      text: '[[Nowhere]] [[Idea]] [[#Top]] [w](https://x.org/Plan.md)',
      moves: { 'Projects/Plan.md': 'Projects/Goal.md' },
      expected: '[[Nowhere]] [[Idea]] [[#Top]] [w](https://x.org/Plan.md)',
    },
  ];

  for (const { name, text, moves, expected } of cases) {
    it(`given ${name}, when its target moves, then the link follows it`, () => {
      // Act
      const result = rewrite(text, files, moves);

      // Assert
      expect(result).toBe(expected);
    });
  }

  it('given a moved note with links relative to it, when it moves, then they point to the same files', () => {
    // Arrange
    const vault = ['A/Note.md', 'A/Sub/Child.md', 'B/Other.md'];

    // Act
    const result = rewrite(
      '[c](Sub/Child.md) [o](../B/Other.md) [[./Sub/Child]]',
      vault,
      { 'A/Note.md': 'Deep/Er/Note.md' },
      'A/Note.md',
    );

    // Assert
    expect(result).toBe('[c](../../A/Sub/Child.md) [o](../../B/Other.md) [[../../A/Sub/Child]]');
  });

  it('given a folder moved with the notes linking within it, when it moves, then relative links stay as they were', () => {
    // Arrange
    const vault = ['A/Note.md', 'A/Sub/Child.md'];

    // Act
    const result = rewrite(
      '[c](Sub/Child.md) [[Child]]',
      vault,
      { 'A/Note.md': 'Z/A/Note.md', 'A/Sub/Child.md': 'Z/A/Sub/Child.md' },
      'A/Note.md',
    );

    // Assert
    expect(result).toBe('[c](Sub/Child.md) [[Child]]');
  });

  it('given a link to a note at the top that moves, when another of its name is beside the link, then it names its path', () => {
    // Arrange: from Other/, [[Idea]] means the top Idea.md, found before the one beside the link.
    const vault = ['Other/Linking.md', 'Idea.md', 'Other/Idea.md'];

    // Act
    const result = rewrite('[[Idea]] [[/Idea]]', vault, { 'Idea.md': 'Elsewhere/Idea.md' }, 'Other/Linking.md');

    // Assert
    expect(result).toBe('[[Elsewhere/Idea]] [[/Elsewhere/Idea]]');
  });

  it('given a note moved beside a link to another of its name, when moved, then the link keeps its own target', () => {
    // Arrange: [[Plan]] means Elsewhere/Plan.md, the shortest path, until a Plan.md lands in the link's folder.
    const vault = ['Projects/Linking.md', 'Elsewhere/Plan.md', 'Inbox/Later/Plan.md'];

    // Act
    const result = rewrite('[[Plan]]', vault, { 'Inbox/Later/Plan.md': 'Projects/Plan.md' }, 'Projects/Linking.md');

    // Assert
    expect(result).toBe('[[Elsewhere/Plan]]');
  });
});

describe('applyLinkEdits', () => {
  it('given edits out of order, when applied, then each replaces its own range', () => {
    // Act
    const text = applyLinkEdits('0123456789', [
      { start: 6, end: 8, text: 'b' },
      { start: 1, end: 3, text: 'aaa' },
    ]);

    // Assert
    expect(text).toBe('0aaa345b89');
  });
});

describe('linkText (UC-21 step 1)', () => {
  const targets = new LinkTargets([
    'Idea.md',
    'Projects/Plan.md',
    'Archive/Plan.md',
    'photo.png',
    'Projects/Notes/Idea 2.md',
  ]);

  it('given a note whose name is the only one, when linked, then its name is written without .md', () => {
    // Act
    const text = linkText('Idea.md', 'Daily.md', targets);

    // Assert
    expect(text).toBe('Idea');
  });

  it('given a name two notes share, when the name leads to the other one, then the path from the top is written', () => {
    // Act
    const text = linkText('Projects/Plan.md', 'Daily.md', targets);

    // Assert
    expect(text).toBe('Projects/Plan');
  });

  it('given a name two notes share, when linked from beside one of them, then its name leads there and is written', () => {
    // Act
    const text = linkText('Projects/Plan.md', 'Projects/Today.md', targets);

    // Assert
    expect(text).toBe('Plan');
  });

  it('given a file that is not a note, when linked, then its extension is kept', () => {
    // Act
    const text = linkText('photo.png', 'Daily.md', targets);

    // Assert
    expect(text).toBe('photo.png');
  });
});

describe('LinkTargets.files', () => {
  it('given paths, when listed, then each file is there once, as spelled', () => {
    // Act
    const files = new LinkTargets(['A.md', 'b/C.png', 'a.md']).files();

    // Assert
    expect(files).toEqual(['A.md', 'b/C.png']);
  });
});

describe('name keys (UC-21 step 2)', () => {
  it('given a link, when keyed, then its last segment is compared without case, a relative one from its note', () => {
    // Assert
    expect(linkNameKey('Projects/Idea', 'Daily.md')).toBe('idea');
    expect(linkNameKey('ÉTÉ.md', 'Daily.md')).toBe('été.md');
    expect(linkNameKey('../Plan', 'Projects/Notes/Today.md')).toBe('plan');
    expect(linkNameKey('../../..', 'Today.md')).toBe('');
  });

  it('given a file, when keyed, then a note answers its name with and without .md', () => {
    // Assert
    expect(fileNameKeys('Projects/Idea.md')).toEqual(['idea.md', 'idea']);
    expect(fileNameKeys('photo.PNG')).toEqual(['photo.png']);
  });
});

function firstLink(text: string): NoteLink {
  const [link] = parseLinks(text);
  if (link === undefined) {
    throw new Error('no link');
  }
  return link;
}

describe('linkContext (FR-NO-12)', () => {
  it('given a link in a line, when its context is taken, then the line and where the link is in it are answered', () => {
    // Arrange
    const text = '# Title\n\n  See [[Idea]] soon.\n';
    const link = firstLink(text);

    // Act
    const context = linkContext(text, link);

    // Assert
    expect(context).toEqual({ line: 3, text: 'See [[Idea]] soon.', start: 4, end: 12 });
  });

  it('given a long line, when its context is taken, then it is cut around the link with ellipses', () => {
    // Arrange
    const text = `${'a'.repeat(300)} [[Idea]] ${'b'.repeat(300)}`;
    const link = firstLink(text);

    // Act
    const context = linkContext(text, link);

    // Assert
    expect(context.text.startsWith('…')).toBe(true);
    expect(context.text.endsWith('…')).toBe(true);
    expect(context.text.slice(context.start, context.end)).toBe('[[Idea]]');
    expect(context.text.length).toBeLessThanOrEqual(2 * CONTEXT_REACH + 10);
  });

  it('given a link on a line with CRLF breaks, when its context is taken, then the break is not in it', () => {
    // Arrange
    const text = 'x\r\n[[Idea]]\r\ny';
    const link = firstLink(text);

    // Act
    const context = linkContext(text, link);

    // Assert
    expect(context).toEqual({ line: 2, text: '[[Idea]]', start: 0, end: 8 });
  });
});

describe('fencedBlocks', () => {
  it('given a note with Windows line breaks, when read, then its fences are found as with Unix ones', () => {
    // Arrange
    const unix = '# Plan\n\n```ts\nconst a = 1;\n```\n\nText';

    // Act
    const windows = fencedBlocks(unix.replaceAll('\n', '\r\n'));

    // Assert
    expect(fencedBlocks(unix)).toEqual([[8, 30]]);
    expect(windows).toEqual([[10, 35]]);
  });
});
