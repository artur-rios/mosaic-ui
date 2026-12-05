// Full-text search over the vault's notes (FR-NO-14): what the User types made into an SQLite FTS5 query that cannot fail
// or mean more than the words typed, and the snippets FTS5 answers made into text with its matches marked.
//
// Each word typed matches the words that start with it, as the User types (`pla` finds "plan"); a phrase in double
// quotes matches those words in that order. Every term goes to FTS5 as a quoted string, so its operators (AND, OR, NOT,
// NEAR), column filters, `*`, `^`, `-` and parentheses are only text. Case and accents are the tokenizer's to ignore
// (`unicode61 remove_diacritics 2`, the System Requirements Document's §4.15 search index).

/** What FTS5's `snippet()` and `highlight()` put around a match, and where `snippet()` cut the text: never in a note. */
export const HIGHLIGHT_START = '\u0002';
export const HIGHLIGHT_END = '\u0003';
export const SNIPPET_CUT = '\u0004';

/** Text shown in the results, and where the search matched in it. */
export interface MarkedText {
  text: string;
  /** Each match, in order: `[start, end)` in `text`, in UTF-16 code units. */
  matches: { start: number; end: number }[];
}

/** Whether a term holds something the tokenizer keeps: a letter, a digit or a private-use character. */
const SEARCHABLE = /[\p{L}\p{N}\p{Co}]/u;
const MARKERS = new RegExp(`[${HIGHLIGHT_START}${HIGHLIGHT_END}]`, 'gu');
const CUTS = new RegExp(SNIPPET_CUT, 'gu');

function quoted(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

/** The terms of what was typed: quoted phrases whole, other words split at spaces and stray quotes. */
function terms(input: string): { text: string; phrase: boolean }[] {
  const found: { text: string; phrase: boolean }[] = [];
  let word = '';
  const endWord = () => {
    if (word !== '') {
      found.push({ text: word, phrase: false });
      word = '';
    }
  };
  for (let index = 0; index < input.length; index++) {
    const character = input.charAt(index);
    if (character === '"') {
      endWord();
      const close = input.indexOf('"', index + 1);
      if (close !== -1) {
        found.push({ text: input.slice(index + 1, close), phrase: true });
        index = close;
      }
    } else if (/\s/u.test(character)) {
      endWord();
    } else {
      word += character;
    }
  }
  endWord();
  return found;
}

/**
 * The FTS5 query for what the User typed: every word as a prefix, every quoted phrase as it is, all of them required.
 * Null when nothing typed can match (only spaces or punctuation): there is nothing to search for.
 */
export function searchQuery(input: string): string | null {
  const parts = terms(input)
    .filter((term) => SEARCHABLE.test(term.text))
    .map((term) => (term.phrase ? quoted(term.text.trim()) : `${quoted(term.text)}*`));
  return parts.length === 0 ? null : parts.join(' ');
}

/** A snippet or highlighted text as shown: the matches marked, lines and spaces as one space, cuts as an ellipsis. */
export function markedText(raw: string): MarkedText {
  let text = '';
  let space = false;
  let start = -1;
  const matches: MarkedText['matches'] = [];
  const put = (value: string) => {
    if (space && text !== '') {
      text += ' ';
    }
    space = false;
    text += value;
  };
  for (const character of raw) {
    if (character === HIGHLIGHT_START) {
      put('');
      start = text.length;
    } else if (character === HIGHLIGHT_END) {
      if (start !== -1) {
        matches.push({ start, end: text.length });
      }
      start = -1;
    } else if (character === SNIPPET_CUT) {
      put('…');
    } else if (/\s/u.test(character)) {
      space = true;
    } else {
      put(character);
    }
  }
  return { text, matches };
}

/** The line, from 1, of a snippet's first match in the note's text; null when it has no match or is not in it. */
export function matchLine(body: string, raw: string): number | null {
  const snippet = raw.replace(CUTS, '');
  const first = snippet.indexOf(HIGHLIGHT_START);
  if (first === -1) {
    return null;
  }
  const at = body.indexOf(snippet.replace(MARKERS, ''));
  if (at === -1) {
    return null;
  }
  const offset = at + snippet.slice(0, first).replace(MARKERS, '').length;
  return body.slice(0, offset).split('\n').length;
}
