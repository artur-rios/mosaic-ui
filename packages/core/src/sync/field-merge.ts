// The field-by-field merge of a record (FR-SY-04, UC-15 AF-01): each field keeps the latest change to it, whichever
// side made it, so two devices changing different fields of one record both keep their change. A record's body is
// the UTF-8 JSON of a FieldRecord; each field carries when it was last changed on the device that changed it.

/** A field's value and when it was last changed, in milliseconds; a removed field's value is null. */
export interface FieldValue {
  v: unknown;
  t: number;
}

export interface FieldRecord {
  /**
   * The format of the record's fields, for the kinds that name one (a project's records, UC-28): a device that reads a
   * format newer than its own leaves the record as it is. Absent for the kinds that name none (a pin, UC-24).
   */
  format?: number;
  fields: Record<string, FieldValue>;
}

/** Orders two changes to one field: the later one, or, at the same time, the one whose value sorts last. */
function later(a: FieldValue, b: FieldValue): FieldValue {
  if (a.t !== b.t) {
    return a.t > b.t ? a : b;
  }
  return JSON.stringify(a.v) >= JSON.stringify(b.v) ? a : b;
}

/** Merges two versions of a record: every field either side has, at its latest change. */
export function mergeFields(ours: FieldRecord, theirs: FieldRecord): FieldRecord {
  const fields: Record<string, FieldValue> = {};
  for (const name of [...new Set([...Object.keys(ours.fields), ...Object.keys(theirs.fields)])].sort()) {
    const mine = ours.fields[name];
    const other = theirs.fields[name];
    const kept = mine === undefined ? other : other === undefined ? mine : later(mine, other);
    if (kept !== undefined) {
      fields[name] = kept;
    }
  }
  const format = Math.max(ours.format ?? 0, theirs.format ?? 0);
  return format === 0 ? { fields } : { format, fields };
}

/** Reads a record's body; null when it is not a FieldRecord. */
export function readFieldRecord(body: Uint8Array): FieldRecord | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { format?: unknown; fields?: unknown };
    if (typeof parsed.fields !== 'object' || parsed.fields === null || Array.isArray(parsed.fields)) {
      return null;
    }
    if (parsed.format !== undefined && typeof parsed.format !== 'number') {
      return null;
    }
    for (const value of Object.values(parsed.fields as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null || typeof (value as { t?: unknown }).t !== 'number') {
        return null;
      }
    }
    return parsed as FieldRecord;
  } catch {
    return null;
  }
}

/** A record's body: its format first, when it has one, then its fields. */
export function writeFieldRecord(record: FieldRecord): Uint8Array {
  const written =
    record.format === undefined ? { fields: record.fields } : { format: record.format, fields: record.fields };
  return new TextEncoder().encode(JSON.stringify(written));
}
