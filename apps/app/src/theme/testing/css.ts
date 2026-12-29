// A small reader of the app's stylesheets, for the tests that guard the look: jsdom applies no stylesheet, so a test
// reads the text of one. It knows the forms the app writes, and throws on any other, so that nothing a guard should
// have read is passed over in silence.

/** One rule of a stylesheet, and the media query it is in. */
export interface CssRule {
  /**
   * The query without `@media`, such as `(width < 600px)`, or null outside any. A container's keeps its at-rule, such as
   * `@container (height < 44px)`: such a rule is not one that always holds, and a guard that lists the queries it knows
   * refuses it until it is named there.
   */
  media: string | null;
  /** As written, a list with its commas and its line breaks. */
  selector: string;
  declarations: [property: string, value: string][];
}

/** The at-rules that hold nothing a rule could: skipped. */
const SKIPPED = /^@(?:import|font-face)\b/u;

/** The index after the string that opens at `start`. */
function afterString(css: string, start: number): number {
  let at = start + 1;
  while (at < css.length && css[at] !== css[start]) {
    at += css[at] === '\\' ? 2 : 1;
  }
  return at + 1;
}

/** `css` with each comment replaced by a space, strings kept as they are. */
function withoutComments(css: string): string {
  let kept = '';
  let at = 0;
  while (at < css.length) {
    if (css[at] === '"' || css[at] === "'") {
      const end = afterString(css, at);
      kept += css.slice(at, end);
      at = end;
    } else if (css.startsWith('/*', at)) {
      const end = css.indexOf('*/', at + 2);
      if (end === -1) {
        throw new Error('A comment of the stylesheet is never closed.');
      }
      kept += ' ';
      at = end + 2;
    } else {
      kept += css.charAt(at);
      at += 1;
    }
  }
  return kept;
}

/** One piece of a stylesheet: what stands before a block and the block, or a statement with no block. */
interface Piece {
  text: string;
  block: string | null;
}

/** The pieces of `css`, which has no comment: cut at the semicolons and blocks that are in no string or parenthesis. */
function pieces(css: string): Piece[] {
  const found: Piece[] = [];
  let start = 0;
  let open = -1;
  let braces = 0;
  let parentheses = 0;
  let at = 0;
  while (at < css.length) {
    const character = css.charAt(at);
    if (character === '"' || character === "'") {
      at = afterString(css, at);
      continue;
    }
    if (character === '(') {
      parentheses += 1;
    } else if (character === ')') {
      parentheses -= 1;
    } else if (parentheses === 0 && character === '{') {
      if (braces === 0) {
        open = at;
      }
      braces += 1;
    } else if (parentheses === 0 && character === '}') {
      braces -= 1;
      if (braces < 0) {
        throw new Error(`The stylesheet has a } too many after "${css.slice(start, at).trim()}".`);
      }
      if (braces === 0) {
        found.push({ text: css.slice(start, open).trim(), block: css.slice(open + 1, at) });
        start = at + 1;
      }
    } else if (parentheses === 0 && braces === 0 && character === ';') {
      found.push({ text: css.slice(start, at).trim(), block: null });
      start = at + 1;
    }
    at += 1;
  }
  if (braces !== 0 || parentheses !== 0) {
    throw new Error(`A block of the stylesheet is never closed: "${css.slice(start).trim()}".`);
  }
  const rest = css.slice(start).trim();
  return rest === '' ? found : [...found, { text: rest, block: null }];
}

/** The declarations of a rule's block, each value on one line. */
function declarationsOf(selector: string, block: string): CssRule['declarations'] {
  return pieces(block)
    .filter(({ text, block: inner }) => text !== '' || inner !== null)
    .map(({ text, block: inner }) => {
      const colon = text.indexOf(':');
      if (inner !== null || colon === -1) {
        throw new Error(`Not a declaration, in "${selector}": "${text}".`);
      }
      return [
        text.slice(0, colon).trim(),
        text
          .slice(colon + 1)
          .trim()
          .replaceAll(/\s+/gu, ' '),
      ];
    });
}

function rulesOf(css: string, media: string | null): CssRule[] {
  return pieces(css).flatMap(({ text, block }): CssRule[] => {
    if (SKIPPED.test(text) || (text === '' && block === null)) {
      return [];
    }
    if (block !== null && media === null && /^@media\b/u.test(text)) {
      return rulesOf(block, text.slice('@media'.length).trim());
    }
    if (block !== null && media === null && text.startsWith('@container (')) {
      return rulesOf(block, text.replaceAll(/\s+/gu, ' '));
    }
    if (block === null || text.startsWith('@')) {
      throw new Error(`Not a rule the tests can read: "${text}".`);
    }
    return [{ media, selector: text, declarations: declarationsOf(text, block) }];
  });
}

/**
 * The rules of a stylesheet, in order. Comments, `@import` and `@font-face` are left out; one level of `@media`
 * or of `@container` with no name is read; anything else throws.
 */
export function parseCss(css: string): CssRule[] {
  return rulesOf(withoutComments(css), null);
}

/** The selectors of a rule's list, each on one line, cut at the commas that are in no parenthesis. */
export function selectorsOf({ selector }: Pick<CssRule, 'selector'>): string[] {
  const found = [''];
  let depth = 0;
  for (const character of selector.replaceAll(/\s+/gu, ' ')) {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (character === ',' && depth === 0) {
      found.push('');
    } else {
      found.push((found.pop() ?? '') + character);
    }
  }
  return found.map((each) => each.trim());
}

/** Whether no rule names exactly `selector` in its list inside `media`. */
export function absent(rules: readonly CssRule[], selector: string, media: string | null = null): boolean {
  return !rules.some((rule) => rule.media === media && selectorsOf(rule).includes(selector));
}

/**
 * What the rules that name exactly `selector` in their list declare inside `media`, a later one over an earlier. Throws
 * when there is none: what a rule that is gone does not declare would prove nothing. Ask `absent` where none is meant.
 */
export function declaredFor(
  rules: readonly CssRule[],
  selector: string,
  media: string | null = null,
): Record<string, string> {
  if (absent(rules, selector, media)) {
    throw new Error(`No rule for "${selector}" ${media === null ? 'outside a query' : `in "${media}"`}.`);
  }
  return Object.fromEntries(
    rules
      .filter((rule) => rule.media === media && selectorsOf(rule).includes(selector))
      .flatMap(({ declarations }) => declarations),
  );
}
