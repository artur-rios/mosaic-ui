import { MosaicError } from '../errors';
import { AmbiguousIdError, type IdMatch } from '../id-prefix';

// What reviewing and undoing an item's history refuses (UC-69, FR-HI-02 to FR-HI-04), each saying why. What the item
// itself refuses of the value an undo would restore (a title now taken, a deleted milestone, a removed column) is the
// item's own error, as its detail would say it.

/** No entry of the history kept here has this id, or one starting with it. */
export class HistoryEntryNotFoundError extends MosaicError {
  constructor() {
    super('history-entry-not-found', 'No change in the history has this id.');
  }
}

/** More than one entry's id starts with what was given. */
export class HistoryEntryAmbiguousError extends AmbiguousIdError {
  readonly count: number;

  constructor(
    readonly given: string,
    matches: readonly IdMatch[],
  ) {
    super(
      'history-entry-ambiguous',
      `${String(matches.length)} changes have an id starting with "${given}": give more of it.`,
      matches,
    );
    this.count = matches.length;
  }
}

/** The item the change was made to is no longer here: deleted permanently, or never held by this device. */
export class HistoryItemGoneError extends MosaicError {
  constructor() {
    super('history-item-gone', 'The item this change was made to no longer exists.');
  }
}

/** The item the change was made to is in the Trash: a change of it is undone once it is restored. */
export class HistoryItemInTrashError extends MosaicError {
  constructor() {
    super('history-item-in-trash', 'The item this change was made to is in the Trash: restore it first.');
  }
}

/** Undoing a move between projects (UC-62) needs the project it came from, which is gone. */
export class HistoryProjectGoneError extends MosaicError {
  constructor() {
    super('history-project-gone', 'The project it was moved from no longer exists, so it cannot be moved back.');
  }
}

/** The item is already as it was before the change: undoing it changes nothing. */
export class HistoryNothingToUndoError extends MosaicError {
  constructor() {
    super('history-nothing-to-undo', 'It is already as it was before this change: there is nothing to undo.');
  }
}

/** A field an undo would restore, changed since the entry (AF-01): its name, its value now and the value restored. */
export interface ChangedField {
  field: string;
  /** How the history names the field (history-words.ts). */
  label: string;
  current: unknown;
  restored: unknown;
}

/**
 * Fields the undo would restore changed since the entry (UC-69 AF-01): the app asks whether to restore them anyway, and
 * the CLI exits naming them unless `--anyway` is given.
 */
export class HistoryChangedSinceError extends MosaicError {
  constructor(readonly fields: readonly ChangedField[]) {
    super(
      'history-changed-since',
      `Changed since: ${fields.map((field) => field.label).join(', ')}. Undo it anyway to restore ${
        fields.length === 1 ? 'it' : 'them'
      } too.`,
    );
  }
}
