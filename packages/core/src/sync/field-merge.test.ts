import { describe, expect, it } from 'vitest';

import { mergeFields, type FieldRecord } from './field-merge';

const record = (fields: FieldRecord['fields']): FieldRecord => ({ fields });

describe('mergeFields (field by field, FR-SY-04)', () => {
  it('given different fields changed on both sides, when merged, then each keeps its own change', () => {
    const ours = record({ title: { v: 'Buy milk', t: 20 }, done: { v: false, t: 10 } });
    const theirs = record({ title: { v: 'Buy bread', t: 10 }, done: { v: true, t: 30 } });

    expect(mergeFields(ours, theirs)).toEqual(record({ title: { v: 'Buy milk', t: 20 }, done: { v: true, t: 30 } }));
  });

  it('given a field only one side has, when merged, then it is kept', () => {
    expect(mergeFields(record({ a: { v: 1, t: 1 } }), record({ b: { v: 2, t: 1 } }))).toEqual(
      record({ a: { v: 1, t: 1 }, b: { v: 2, t: 1 } }),
    );
  });

  it('given the same field changed at the same time on both sides, when merged either way, then the same value wins', () => {
    const ours = record({ title: { v: 'A', t: 5 } });
    const theirs = record({ title: { v: 'B', t: 5 } });

    expect(mergeFields(ours, theirs)).toEqual(mergeFields(theirs, ours));
  });

  it('given a field removed on one side later than the other changed it, when merged, then the removal wins', () => {
    const ours = record({ due: { v: null, t: 9 } });
    const theirs = record({ due: { v: '2026-12-24', t: 3 } });

    expect(mergeFields(ours, theirs)).toEqual(ours);
  });
});
