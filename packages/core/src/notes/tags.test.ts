import { describe, expect, it } from 'vitest';

import { isTagUnder, noteTags, parseTags, tagKey } from './tags';

describe('parseTags', () => {
  const cases: { name: string; text: string; expected: string[] }[] = [
    { name: 'a tag on its own', text: '#idea', expected: ['idea'] },
    { name: 'a tag among words', text: 'An #idea for later.', expected: ['idea'] },
    { name: 'a tag at the start of a line, without a space after #', text: 'One\n#idea\n', expected: ['idea'] },
    { name: 'a heading', text: '# Heading\n## Another', expected: [] },
    { name: 'a tag in a heading', text: '## Plans #work', expected: ['work'] },
    { name: 'a nested tag', text: '#project/alpha/notes', expected: ['project/alpha/notes'] },
    {
      name: 'letters of any script and accents',
      text: '#café #日本語 #Ünïcode',
      expected: ['café', '日本語', 'Ünïcode'],
    },
    { name: 'underscores and hyphens', text: '#to_do-list', expected: ['to_do-list'] },
    { name: 'only digits', text: '#1984 and #2024', expected: [] },
    { name: 'digits with a letter or a hyphen', text: '#y1984 #2024-plan', expected: ['y1984', '2024-plan'] },
    { name: 'a # inside a word', text: 'C#sharp and foo#bar', expected: [] },
    { name: 'a web address with a fragment', text: 'https://example.com/page#section', expected: [] },
    { name: 'links to headings', text: '[[Note#Heading]] [[#Heading]] [text](#heading)', expected: [] },
    { name: 'an escaped #', text: '\\#notatag', expected: [] },
    { name: 'inline code', text: 'Run `#notatag` here, and ``#neither``.', expected: [] },
    { name: 'a fenced code block', text: '```\n#notatag\n```\n#tag', expected: ['tag'] },
    { name: 'a tilde fence', text: '~~~sh\n# comment\n#notatag\n~~~', expected: [] },
    { name: 'a comment', text: '%% #notatag %% #tag', expected: ['tag'] },
    { name: 'front matter', text: '---\ntitle: x #notatag\n---\n#tag', expected: ['tag'] },
    { name: 'a rule that is not front matter', text: 'Text\n---\n#tag', expected: ['tag'] },
    { name: 'punctuation after a tag', text: '#tag. #other, #third! (#inner)', expected: ['tag', 'other', 'third'] },
    { name: 'a tag right after another', text: '#a#b', expected: ['a'] },
    { name: 'a trailing slash', text: '#area/', expected: ['area'] },
    { name: 'a tab or a non-breaking space before it', text: 'x\t#one x #two', expected: ['one', 'two'] },
    { name: 'a bare #', text: '# and #', expected: [] },
  ];

  it.each(cases)('given $name, when parsed, then finds $expected', ({ text, expected }) => {
    // Arrange, Act
    const tags = parseTags(text);

    // Assert
    expect(tags.map((tag) => tag.tag)).toEqual(expected);
  });

  it('given tags, when parsed, then says where each is, its # included', () => {
    // Arrange
    const text = 'See #idea and #work/plan.';

    // Act
    const tags = parseTags(text);

    // Assert
    expect(tags).toEqual([
      { tag: 'idea', start: 4, end: 9 },
      { tag: 'work/plan', start: 14, end: 24 },
    ]);
    expect(tags.map((tag) => text.slice(tag.start, tag.end))).toEqual(['#idea', '#work/plan']);
  });

  it('given CRLF line breaks, when parsed, then a tag ends before the carriage return', () => {
    // Arrange, Act
    const tags = parseTags('#one\r\n#two\r\n');

    // Assert
    expect(tags.map((tag) => tag.tag)).toEqual(['one', 'two']);
  });
});

describe('tagKey', () => {
  it.each([
    ['Idea', 'idea'],
    ['#Idea', 'idea'],
    ['  #Work/Plan  ', 'work/plan'],
    ['CAFÉ', 'café'],
    ['café', 'café'],
  ])('given %j, when made a key, then it is %j', (given, expected) => {
    // Arrange, Act
    const key = tagKey(given);

    // Assert
    expect(key).toBe(expected);
  });
});

describe('noteTags', () => {
  it('given a tag written in several cases and spellings, when listed, then it is one lowercase tag, sorted', () => {
    // Arrange
    const text = '#Work and #work and #WORK/plan, #café #Café #alpha';

    // Act
    const tags = noteTags(text);

    // Assert
    expect(tags).toEqual(['alpha', 'café', 'work', 'work/plan']);
  });
});

describe('isTagUnder', () => {
  it.each([
    ['work', 'work', true],
    ['work/plan', 'work', true],
    ['work/plan/q1', 'work/plan', true],
    ['workshop', 'work', false],
    ['work', 'work/plan', false],
  ])('given %j and %j, when compared, then answers %j', (tag, wanted, expected) => {
    // Arrange, Act
    const under = isTagUnder(tag, wanted);

    // Assert
    expect(under).toBe(expected);
  });
});
