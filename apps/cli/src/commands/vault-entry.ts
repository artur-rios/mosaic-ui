import { AmbiguousIdError, ID_PREFIX_LENGTH, MosaicError, matchingIds, type IdMatch } from '@mosaic/core';

/** A note, drawing, attachment or folder of the vault: where it is and the item it is. */
export interface VaultEntryItem {
  path: string;
  itemId: string;
}

/** What was given names more than one note, drawing, attachment or folder (FR-CL-05): they are listed. */
export class VaultEntryAmbiguousError extends AmbiguousIdError {
  constructor(given: string, kind: string, matches: readonly IdMatch[]) {
    super(
      'entry-ambiguous',
      `${String(matches.length)} ${kind}s match “${given}”, by their path or the start of their id: give more of it.`,
      matches,
    );
  }
}

/**
 * The path of the `kind` `given` names among `candidates` (FR-CL-05): by its path, as `byPath` finds it, or by its
 * item's id, whole or by at least its first 8 characters. A path naming one and the start of an id naming another is
 * refused, listing both; the two naming the same one is no conflict. When neither names one, `byPath`'s own refusal
 * comes back; an id given by fewer than 8 characters is refused naming the rule.
 */
export async function pathOrId(
  given: string,
  candidates: readonly VaultEntryItem[],
  kind: string,
  byPath: () => Promise<string>,
): Promise<string> {
  let path: string | null = null;
  let notFound: unknown = null;
  try {
    path = await byPath();
  } catch (error: unknown) {
    if (!(error instanceof MosaicError && error.code.endsWith('-not-found'))) {
      throw error;
    }
    notFound = error;
  }
  const wanted = given.trim();
  const byId =
    path === null || wanted.length >= ID_PREFIX_LENGTH ? matchingIds(candidates, wanted, (each) => each.itemId) : [];
  const atPath = path === null ? [] : [candidates.find((each) => each.path === path) ?? { path, itemId: '' }];
  const found = [...atPath, ...byId.filter((each) => !atPath.some((one) => one.itemId === each.itemId))];
  if (found.length > 1) {
    throw new VaultEntryAmbiguousError(
      wanted,
      kind,
      found.map((each) => ({ id: each.itemId, kind, title: each.path })),
    );
  }
  const [one] = found;
  if (one === undefined) {
    throw notFound;
  }
  return one.path;
}
