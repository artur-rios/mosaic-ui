import { describe, expect, it } from 'vitest';

import { absent, declaredFor, parseCss, selectorsOf } from './css';

describe('parseCss', () => {
  it('given a rule, when parsed, then its selector and its declarations come back in order', () => {
    // Act
    const rules = parseCss('.a,\n.b > c {\n  color: red;\n  margin: 0\n    auto;\n}');

    // Assert
    expect(rules).toEqual([
      {
        media: null,
        selector: '.a,\n.b > c',
        declarations: [
          ['color', 'red'],
          ['margin', '0 auto'],
        ],
      },
    ]);
  });

  it('given a rule inside a media query, when parsed, then it comes back with that query, and the next without', () => {
    // Act
    const rules = parseCss('@media (width < 600px) { .a { gap: 0; } .b { gap: 1px } } .c { gap: 2px; }');

    // Assert
    expect(rules.map(({ media, selector }) => [media, selector])).toEqual([
      ['(width < 600px)', '.a'],
      ['(width < 600px)', '.b'],
      [null, '.c'],
    ]);
  });

  it('given comments, imports and font faces, when parsed, then they produce no rule', () => {
    // Act
    const rules = parseCss(
      "/* .no { color: red; } */ @import 'a.css'; @import url('b;c.css'); @font-face { font-family: 'X'; }",
    );

    // Assert
    expect(rules).toEqual([]);
  });

  it('given a comment inside a rule, when parsed, then the declarations around it are kept', () => {
    // Act
    const rules = parseCss('.a { color: /* why */ red; /* gap: 0; */ margin: 0; }');

    // Assert
    expect(rules[0]?.declarations).toEqual([
      ['color', 'red'],
      ['margin', '0'],
    ]);
  });

  it('given braces, semicolons and comment marks in strings and addresses, when parsed, then they are only text', () => {
    // Act
    const rules = parseCss(
      `.a[title='}'] { content: '/* ; } \\' */'; background: url(data:image/png;base64,AA); --x: "{"; }`,
    );

    // Assert
    expect(rules).toEqual([
      {
        media: null,
        selector: ".a[title='}']",
        declarations: [
          ['content', "'/* ; } \\' */'"],
          ['background', 'url(data:image/png;base64,AA)'],
          ['--x', '"{"'],
        ],
      },
    ]);
  });

  it("given Bifrost's minified form, when parsed, then it reads as the app's own", () => {
    // Act
    const rules = parseCss(
      ':root{\n--a:1px;\n}\n@media (prefers-color-scheme: dark){:root:not([x="y"]){\n--a:2px;\n}}',
    );

    // Assert
    expect(rules).toEqual([
      { media: null, selector: ':root', declarations: [['--a', '1px']] },
      { media: '(prefers-color-scheme: dark)', selector: ':root:not([x="y"])', declarations: [['--a', '2px']] },
    ]);
  });

  it("given a rule inside a container's query, when parsed, then it comes back with that query, never as one that always holds", () => {
    // Act
    const rules = parseCss('@container (height\n < 44px) { .a { gap: 0; } } .b { gap: 1px; }');

    // Assert
    expect(rules.map(({ media, selector }) => [media, selector])).toEqual([
      ['@container (height < 44px)', '.a'],
      [null, '.b'],
    ]);
  });

  // The guards read what this answers: a form it does not know must stop them, never slip past them.
  it.each([
    ['an at-rule it does not know', '@supports (gap: 0) { .a { gap: 0; } }', '@supports'],
    ['a statement it does not know', "@charset 'utf-8';", '@charset'],
    ['a media query inside another', '@media print { @media (width < 1px) { .a { gap: 0; } } }', '@media'],
    ['a container inside a media query', '@media print { @container (width < 1px) { .a { gap: 0; } } }', '@container'],
    ['a container with a name', '@container side (width < 1px) { .a { gap: 0; } }', '@container side'],
    ['a rule inside a rule', '.a { color: red; .b { color: blue; } }', '.b'],
    ['a declaration with no value', '.a { color }', 'color'],
    ['a block never closed', '.a { color: red;', 'closed'],
    ['a brace too many', '.a { color: red; } }', '}'],
    ['a comment never closed', '.a { } /* b', 'closed'],
    ['text after the last rule', '.a { color: red; } .b', '.b'],
  ])('given %s, when parsed, then it throws and says so', (_, css, named) => {
    // Act
    const parse = () => parseCss(css);

    // Assert
    expect(parse).toThrow(named);
  });
});

describe('selectorsOf', () => {
  it('given a list, when cut, then each selector is on one line, and a comma in parentheses parts nothing', () => {
    // Act
    const selectors = selectorsOf({ selector: '.a,\n:is(.b, .c:not(.d, .e))\n  > .f' });

    // Assert
    expect(selectors).toEqual(['.a', ':is(.b, .c:not(.d, .e)) > .f']);
  });
});

describe('declaredFor', () => {
  const RULES = parseCss('.a, .b { gap: 0; color: red; } @media print { .a { gap: 1px; } } .b { gap: 2px; }');

  it('given two rules for a selector, when read, then the later one is laid over the earlier, in its query alone', () => {
    // Act
    const read = [declaredFor(RULES, '.b'), declaredFor(RULES, '.a', 'print')];

    // Assert
    expect(read).toEqual([{ gap: '2px', color: 'red' }, { gap: '1px' }]);
  });

  it.each([
    ['.c', null, 'No rule for ".c" outside a query.'],
    ['.b', 'print', 'No rule for ".b" in "print".'],
  ])('given a selector no rule has, when read, then it throws, and it is absent: %s in %s', (selector, media, said) => {
    // Act
    const read = () => declaredFor(RULES, selector, media);

    // Assert
    expect(read).toThrow(said);
    expect(absent(RULES, selector, media)).toBe(true);
    expect(absent(RULES, '.a', media)).toBe(false);
  });
});
