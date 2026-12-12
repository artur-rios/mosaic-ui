import { MosaicError } from '../errors';
import { systemClock, type Clock } from '../platform/clock';
import { mergeFields, readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';
import type { ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';

// The vault's Pomodoro settings (UC-49, FR-PO-09, the System Requirements Document §4.14 PomodoroSettings): the focus,
// short break and long break lengths, in minutes, and the focus sessions before a long break. Every device reads the
// defaults until the User changes them (step 1); a session takes its length from what `read` answers when it starts
// (UC-45), and the break offered the number of sessions before a long break the settings say when it is offered (UC-47),
// so a change applies from the next session on every device and never to the one on (AF-02).
//
// Each value is a whole number from 1 (AF-01) to its most, the owner's decision of 2026-12-12: 240 minutes of focus,
// 120 for each break and 12 sessions before a long break. A change outside them is refused, naming the field and its
// range, and nothing is saved.
//
// The settings are one record of the vault: an item of kind `pomodoro-settings`, encrypted with the personal content key
// (Pomodoro is a full device's, §7), named by its kind, whose identifier is derived from that key
// (vault/pomodoro-settings-id.ts), so two devices making it before they sync make one item. Its body is a FieldRecord of
// format 1, merged field by field, the later change to each field winning (FR-SY-06):
//
//   focusMinutes             the focus length, in minutes
//   shortBreakMinutes        the short break's length, in minutes
//   longBreakMinutes         the long break's length, in minutes
//   sessionsBeforeLongBreak  the focus sessions completed before a long break is offered
//
// A change writes only the fields whose value it changes, so two devices changing two values keep both. A field the
// record lacks, or holds no whole number of 1 or more in, reads as its default. Should a device hold two records of the
// kind, as the record's identifier read from another key would make, it reads them merged, each field at its latest change.

/** What the Pomodoro settings say (§4.14): each value 1 or more. */
export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  sessionsBeforeLongBreak: number;
}

/** The settings, in the order the User sees them. */
export const POMODORO_SETTING_FIELDS = [
  'focusMinutes',
  'shortBreakMinutes',
  'longBreakMinutes',
  'sessionsBeforeLongBreak',
] as const satisfies readonly (keyof PomodoroSettings)[];

export type PomodoroSettingField = (typeof POMODORO_SETTING_FIELDS)[number];

/** The settings until the User changes them (FR-PO-09, UC-49 step 1): 25, 5 and 15 minutes, and 4 sessions. */
export const DEFAULT_POMODORO_SETTINGS: Readonly<PomodoroSettings> = Object.freeze({
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
});

/** What each value may be (AF-01, the owner's decision of 2026-12-12): a whole number from `min` to `max`. */
export const POMODORO_SETTING_RANGES: Readonly<Record<PomodoroSettingField, { min: number; max: number }>> = {
  focusMinutes: { min: 1, max: 240 },
  shortBreakMinutes: { min: 1, max: 120 },
  longBreakMinutes: { min: 1, max: 120 },
  sessionsBeforeLongBreak: { min: 1, max: 12 },
};

/** How each value is named when it is refused. */
const SAID: Readonly<Record<PomodoroSettingField, { name: string; unit: string }>> = {
  focusMinutes: { name: 'The focus length', unit: ' of minutes' },
  shortBreakMinutes: { name: 'The short break', unit: ' of minutes' },
  longBreakMinutes: { name: 'The long break', unit: ' of minutes' },
  sessionsBeforeLongBreak: { name: 'The sessions before a long break', unit: '' },
};

/** Why `value` cannot be the setting `field` (AF-01), naming it and its range; null when it can. */
export function pomodoroSettingProblem(field: PomodoroSettingField, value: number): string | null {
  const { min, max } = POMODORO_SETTING_RANGES[field];
  if (Number.isInteger(value) && value >= min && value <= max) {
    return null;
  }
  const { name, unit } = SAID[field];
  return `${name} must be a whole number${unit}, from ${String(min)} to ${String(max)}.`;
}

/** A value of the settings that cannot be, and why. */
export interface PomodoroSettingProblem {
  field: PomodoroSettingField;
  message: string;
}

/** A change of the settings holds a value out of its range or not a whole number (AF-01): nothing was saved. */
export class PomodoroSettingsInvalidError extends MosaicError {
  constructor(readonly problems: readonly PomodoroSettingProblem[]) {
    super('pomodoro-settings-invalid', problems.map(({ message }) => message).join(' '));
  }
}

/** Refuses `changes` with PomodoroSettingsInvalidError when a value cannot be, saying each, in the settings' order. */
export function checkPomodoroSettings(changes: Partial<PomodoroSettings>): void {
  const problems: PomodoroSettingProblem[] = [];
  for (const field of POMODORO_SETTING_FIELDS) {
    const value = changes[field];
    const message = value === undefined ? null : pomodoroSettingProblem(field, value);
    if (message !== null) {
      problems.push({ field, message });
    }
  }
  if (problems.length > 0) {
    throw new PomodoroSettingsInvalidError(problems);
  }
}

/** The kind of the settings' item (§4.14), merged field by field. */
export const POMODORO_SETTINGS_KIND = 'pomodoro-settings';

/** The format of the settings' record this version reads and writes. */
export const SETTINGS_RECORD_FORMAT = 1;

/** The records of `bodies` this version reads. */
function recordsOf(bodies: readonly Uint8Array[]): FieldRecord[] {
  return bodies
    .map((body) => readFieldRecord(body))
    .filter((record): record is FieldRecord => record?.format === SETTINGS_RECORD_FORMAT);
}

/** What the settings' records `bodies` say, merged field by field; the defaults for what none of them says. */
export function readPomodoroSettings(bodies: readonly Uint8Array[]): PomodoroSettings {
  const merged = recordsOf(bodies).reduce<FieldRecord>((all, record) => mergeFields(all, record), { fields: {} });
  const settings = { ...DEFAULT_POMODORO_SETTINGS };
  for (const field of POMODORO_SETTING_FIELDS) {
    const value = merged.fields[field]?.v;
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
      settings[field] = value;
    }
  }
  return settings;
}

/** When the records `bodies` were last changed: their latest field's time; 0 without any. */
function lastChangedAt(bodies: readonly Uint8Array[]): number {
  return Math.max(0, ...recordsOf(bodies).flatMap((record) => Object.values(record.fields).map(({ t }) => t)));
}

/** Where the sessions read the vault's Pomodoro settings from. */
export interface PomodoroSettingsSource {
  /** The settings as they are now: a copy, the caller's to change. */
  read(): Promise<PomodoroSettings>;
}

/** The defaults alone, where no vault keeps settings. */
export const defaultPomodoroSettings: PomodoroSettingsSource = {
  read: () => Promise.resolve({ ...DEFAULT_POMODORO_SETTINGS }),
};

/** A change of the settings saved (UC-49 step 2): the settings now, and the values it changed, in their order. */
export interface PomodoroSettingsChange {
  settings: PomodoroSettings;
  changed: PomodoroSettingField[];
}

export interface VaultPomodoroSettingsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  /** What saves the record: the SyncEngine. */
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /** The record's identifier, derived from the personal key: ProjectContentKeys. A record held, or a new one, without. */
  settingsId?: () => Promise<string>;
  clock?: Clock;
  newId?: () => string;
}

/** The vault's Pomodoro settings in its record (UC-49), synced as the vault's other records are. */
export class VaultPomodoroSettings implements PomodoroSettingsSource {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: VaultPomodoroSettingsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
  }

  async read(): Promise<PomodoroSettings> {
    return readPomodoroSettings((await this.held()).map(({ body }) => body));
  }

  /**
   * Changes the values `changes` gives (step 2), the others kept, once every change before it ended: those that differ
   * from the settings now are written to the record, saved to sync, at this device's now, or just after the latest change
   * the records hold when this device's clock is behind the one that made it, so the change wins everywhere.
   * PomodoroSettingsInvalidError, nothing saved, when a value cannot be (AF-01).
   */
  change(changes: Partial<PomodoroSettings>): Promise<PomodoroSettingsChange> {
    const next = this.changing.then(
      () => this.changeNow(changes),
      () => this.changeNow(changes),
    );
    this.changing = next.catch(() => undefined);
    return next;
  }

  private async changeNow(changes: Partial<PomodoroSettings>): Promise<PomodoroSettingsChange> {
    checkPomodoroSettings(changes);
    const held = await this.held();
    const bodies = held.map(({ body }) => body);
    const settings = readPomodoroSettings(bodies);
    const changed = POMODORO_SETTING_FIELDS.filter((field) => {
      const value = changes[field];
      return value !== undefined && value !== settings[field];
    });
    if (changed.length === 0) {
      return { settings, changed };
    }
    const itemId = (await this.options.settingsId?.()) ?? held[0]?.itemId ?? this.newId();
    const at = Math.max(this.clock.now().getTime(), lastChangedAt(bodies) + 1);
    const previous = held.find((item) => item.itemId === itemId);
    const record = (previous === undefined ? null : readFieldRecord(previous.body)) ?? { fields: {} };
    const fields: FieldRecord['fields'] = { ...record.fields };
    for (const field of changed) {
      const value = changes[field] ?? settings[field];
      fields[field] = { v: value, t: at };
      settings[field] = value;
    }
    const body = writeFieldRecord({ format: SETTINGS_RECORD_FORMAT, fields });
    await this.options.sync.save({ itemId, kind: POMODORO_SETTINGS_KIND, name: POMODORO_SETTINGS_KIND, body });
    return { settings, changed };
  }

  /** The settings' records this device holds, out of the Trash, by identifier. */
  private async held(): Promise<LocalItem[]> {
    const items = await (await this.options.items()).ofKind(POMODORO_SETTINGS_KIND);
    return items
      .filter((item) => item.trashedAt === null && item.deleting !== true)
      .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  }
}
