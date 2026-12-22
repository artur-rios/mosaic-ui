import { describe, expect, it } from 'vitest';

import { heldInWords, settleTrashGroup, type GroupRecord } from './project-deletion';

// How a project's records settle in and out of the Trash (UC-31, FR-SY-27), from what a device holds of them alone.

const T = 1_000;

function record(itemId: string, trashedAt: number | null, deletedAt: number | null = null): GroupRecord {
  return { itemId, trashedAt, deletedAt };
}

describe('settleTrashGroup', () => {
  it('given a project and its records all out of the Trash, or all in it, when settled, then nothing changes', () => {
    expect(
      settleTrashGroup({ project: { ...record('p', null), inbox: false }, members: [record('c', null)] }),
    ).toBeNull();
    expect(
      settleTrashGroup({ project: { ...record('p', T, T), inbox: false }, members: [record('c', T, T)] }),
    ).toBeNull();
  });

  it('given the Inbox with records in the Trash, when settled, then they come out of it, the Inbox among them', () => {
    expect(
      settleTrashGroup({
        project: { ...record('p', T), inbox: true },
        members: [record('c', T), record('v', null)],
      }),
    ).toEqual({ action: 'restore', project: true, at: null, ids: ['p', 'c'] });
  });

  it('given the Inbox with work items deleted on their own, when settled, then they stay in the Trash', () => {
    expect(
      settleTrashGroup({
        project: { ...record('p', null), inbox: true },
        members: [record('c', null)],
        workItems: [record('t', T), record('u', null)],
      }),
    ).toBeNull();
    expect(
      settleTrashGroup({
        project: { ...record('p', T), inbox: true },
        members: [record('c', null)],
        workItems: [record('t', T)],
      }),
    ).toEqual({ action: 'restore', project: true, at: null, ids: ['p'] });
  });

  it('given a project deleted with its work items, when one of them is changed meanwhile, then the whole project comes back', () => {
    expect(
      settleTrashGroup({
        project: { ...record('p', T, T), inbox: false },
        members: [record('c', T, T)],
        workItems: [record('t', null, T), record('u', T, T)],
      }),
    ).toEqual({ action: 'restore', project: true, at: T, ids: ['p', 'c', 'u'] });
  });

  it('given the project out of the Trash with its deletion mark and members in it at that time, when settled, then they come back', () => {
    expect(
      settleTrashGroup({
        project: { ...record('p', null, T), inbox: false },
        members: [record('c', T, T), record('v', 2_000, 2_000), record('n', null)],
      }),
    ).toEqual({ action: 'restore', project: false, at: T, ids: ['c'] });
  });

  it('given the project out of the Trash without the mark, as before its deletion arrived, when settled, then nothing comes back', () => {
    expect(
      settleTrashGroup({ project: { ...record('p', null), inbox: false }, members: [record('c', T, T)] }),
    ).toBeNull();
  });

  it('given the project in the Trash and a member out of it with its mark, when settled, then the whole project comes back', () => {
    expect(
      settleTrashGroup({
        project: { ...record('p', T, T), inbox: false },
        members: [record('c', null, T), record('v', T, T), record('n', null)],
      }),
    ).toEqual({ action: 'restore', project: true, at: T, ids: ['p', 'v'] });
  });

  it('given the project in the Trash and members out of it without its mark, when settled, then they join it in the Trash', () => {
    expect(
      settleTrashGroup({
        project: { ...record('p', T, T), inbox: false },
        members: [record('c', null), record('v', null, 500), record('w', T, T)],
      }),
    ).toEqual({ action: 'trash', at: T, ids: ['c', 'v'] });
  });
});

describe('heldInWords', () => {
  it("given what projects hold, when said, then a normal project's are tasks and an issue project's issues and milestones", () => {
    expect(heldInWords('Normal', { workItems: 1, milestones: 0 })).toBe('1 task');
    expect(heldInWords('Issue', { workItems: 2, milestones: 1 })).toBe('2 issues and 1 milestone');
    expect(heldInWords('Issue', { workItems: 0, milestones: 3 })).toBe('3 milestones');
  });
});
