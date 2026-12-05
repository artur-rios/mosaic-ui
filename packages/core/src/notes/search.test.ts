import { describe, expect, it } from 'vitest';

import { HIGHLIGHT_END, HIGHLIGHT_START, markedText, matchLine, searchQuery, SNIPPET_CUT } from './search';

describe('searchQuery', () => {
  const cases: { name: string; input: string; expected: string | null }[] = [
    { name: 'a word', input: 'plan', expected: '"plan"*' },
    { name: 'words', input: '  weekly   plan ', expected: '"weekly"* "plan"*' },
    { name: 'a quoted phrase', input: '"weekly plan" notes', expected: '"weekly plan" "notes"*' },
    { name: 'an unclosed quote', input: '"weekly plan', expected: '"weekly"* "plan"*' },
    { name: 'a quote inside a word', input: 'say"hi', expected: '"say"* "hi"*' },
    {
      name: 'an operator as a word',
      input: 'cats AND dogs OR NOT birds',
      expected: '"cats"* "AND"* "dogs"* "OR"* "NOT"* "birds"*',
    },
    { name: 'NEAR and its parentheses', input: 'NEAR(a b, 3)', expected: '"NEAR(a"* "b,"* "3)"*' },
    { name: 'a column filter', input: 'title:plan', expected: '"title:plan"*' },
    { name: 'a star, a minus and a caret', input: 'pla* -draft ^start', expected: '"pla*"* "-draft"* "^start"*' },
    { name: 'only punctuation', input: '* - ( ) " :', expected: null },
    { name: 'an empty phrase', input: '""', expected: null },
    { name: 'nothing', input: '   ', expected: null },
    { name: 'accents and other scripts', input: 'café 日本', expected: '"café"* "日本"*' },
    { name: 'a hashtag', input: '#idea', expected: '"#idea"*' },
  ];

  it.each(cases)('given $name, when made a query, then it is $expected', ({ input, expected }) => {
    // Arrange, Act
    const query = searchQuery(input);

    // Assert
    expect(query).toBe(expected);
  });
});

const S = HIGHLIGHT_START;
const E = HIGHLIGHT_END;
const CUT = SNIPPET_CUT;

describe('markedText', () => {
  it('given a snippet with highlights, when read, then answers its text and where each match is', () => {
    // Arrange, Act
    const marked = markedText(`The ${S}plan${E} for ${S}Monday${E}.`);

    // Assert
    expect(marked).toEqual({
      text: 'The plan for Monday.',
      matches: [
        { start: 4, end: 8 },
        { start: 13, end: 19 },
      ],
    });
  });

  it('given a cut snippet over several lines, when read, then lines and spaces become one space and cuts an ellipsis', () => {
    // Arrange, Act
    const marked = markedText(`${CUT}end of one\r\n\n  ${S}plan${E}\tnext${CUT}`);

    // Assert
    expect(marked).toEqual({ text: '…end of one plan next…', matches: [{ start: 12, end: 16 }] });
  });

  it('given no highlight, when read, then answers no match', () => {
    // Arrange, Act
    const marked = markedText('Just text');

    // Assert
    expect(marked).toEqual({ text: 'Just text', matches: [] });
  });

  it('given a snippet starting with spaces, when read, then the text is trimmed', () => {
    // Arrange, Act
    const marked = markedText(`\n  ${S}plan${E}  \n`);

    // Assert
    expect(marked).toEqual({ text: 'plan', matches: [{ start: 0, end: 4 }] });
  });
});

describe('matchLine', () => {
  it('given a snippet of a note, when its first match is looked for, then answers its line from 1', () => {
    // Arrange
    const body = '# Week\n\nMonday.\r\nThe plan for Monday.\n';

    // Act
    const line = matchLine(body, `${CUT}Monday.\r\nThe ${S}plan${E} for ${S}Monday${E}.`);

    // Assert
    expect(line).toBe(4);
  });

  it('given a snippet without a match, when its line is looked for, then answers null', () => {
    // Arrange, Act
    const line = matchLine('# Week\n', '# Week');

    // Assert
    expect(line).toBeNull();
  });

  it('given a snippet not in the note, when its line is looked for, then answers null', () => {
    // Arrange, Act
    const line = matchLine('Other text', `The ${S}plan${E}`);

    // Assert
    expect(line).toBeNull();
  });
});
