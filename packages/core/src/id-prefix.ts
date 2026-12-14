import { MosaicError } from './errors';

// FR-CL-05 (UC-70 step 4, AF-03): the CLI gives an item by its id, or by a prefix of at least 8 characters of it, in
// any case. A shorter prefix is refused naming the rule, and one that more than one id starts with is refused listing
// the items it matches, so a script never acts on the wrong one.

/** The fewest characters of an id that name its item. */
export const ID_PREFIX_LENGTH = 8;

/** An item a text given matches: its id, its kind and its title, as an ambiguity lists it. */
export interface IdMatch {
  id: string;
  kind: string;
  title: string;
}

/** A prefix shorter than ID_PREFIX_LENGTH that an id starts with: refused, naming the rule. */
export class IdPrefixTooShortError extends MosaicError {
  constructor(given: string) {
    super(
      'id-prefix-too-short',
      `An id is given whole, or by at least its first ${String(ID_PREFIX_LENGTH)} characters: “${given}” is too short. Give more of it.`,
    );
  }
}

/** A text that names more than one item: refused, the items it matches listed. */
export class AmbiguousIdError extends MosaicError {
  constructor(
    code: string,
    message: string,
    readonly matches: readonly IdMatch[],
  ) {
    super(code, message);
  }
}

/**
 * The candidates `given` names by id: the one whose id it is, in any case and spaces around ignored; else every one whose
 * id starts with it, when it has at least ID_PREFIX_LENGTH characters. A shorter text that an id starts with is
 * IdPrefixTooShortError; nothing given, or nothing matching, answers none.
 */
export function matchingIds<T>(candidates: readonly T[], given: string, idOf: (candidate: T) => string): T[] {
  const wanted = given.trim().toLowerCase();
  if (wanted === '') {
    return [];
  }
  const exact = candidates.find((candidate) => idOf(candidate).toLowerCase() === wanted);
  if (exact !== undefined) {
    return [exact];
  }
  const found = candidates.filter((candidate) => idOf(candidate).toLowerCase().startsWith(wanted));
  if (found.length > 0 && wanted.length < ID_PREFIX_LENGTH) {
    throw new IdPrefixTooShortError(given.trim());
  }
  return found;
}

/** A text's first line, cut at 60 characters: the title an ambiguity lists for an item that has none, as a comment. */
export function titleOfText(text: string): string {
  const line = text.trim().split(/\r?\n/u)[0]?.trim() ?? '';
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
