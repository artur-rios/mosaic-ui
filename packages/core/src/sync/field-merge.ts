// The field-by-field merge of a record (FR-SY-04, UC-15 AF-01): each field keeps the latest change to it, whichever
// side made it, so two devices changing different fields of one record both keep their change. A record's body is
// the UTF-8 JSON of a FieldRecord; each field carries when it was last changed on the device that changed it.

/** A field's value and when it was last changed, in milliseconds; a removed field's value is null. */
export interface FieldValue {
  v: unknown;
  t: number;
}

export interface FieldRecord {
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
  return { fields };
}

/** Reads a record's body; null when it is not a FieldRecord. */
export function readFieldRecord(body: Uint8Array): FieldRecord | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { fields?: unknown };
    if (typeof parsed.fields !== 'object' || parsed.fields === null || Array.isArray(parsed.fields)) {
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

export function writeFieldRecord(record: FieldRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(record));
}
