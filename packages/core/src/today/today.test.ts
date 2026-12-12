import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import type { PinnedNote } from '../notes/note-pins';
import { VaultLockedError } from '../pairing/errors';
import type { RecentNote } from '../notes/recent-notes';
import type { DueMilestone } from '../projects/milestones';
import type { Project } from '../projects/projects';
import type { DueTask, PlannedTask, SuggestedTask, Task } from '../projects/work-items';
import { FakeClock } from '../testing/fake-clock';
import { msUntilNextDay, Today, type TodayOptions } from './today';

// UC-38: the Today dashboard's lists, one section beside the other, for the app and `mosaic today` alike.

const INBOX: Project = {
  id: 'p1',
  kind: 'Normal',
  name: 'Inbox',
  key: 'inbox',
  contentKeyId: 'k1',
  inbox: true,
  createdAt: 0,
  openWorkItems: 2,
};

function due(title: string, dueDate: string, overdue: boolean): DueTask {
  return { task: { id: title, title, dueDate } as Task, project: INBOX, overdue };
}

function planned(title: string, plannedFor: string, earlier: boolean): PlannedTask {
  return { task: { id: title, title, plannedFor } as Task, project: INBOX, earlier };
}

function suggested(title: string, startDate: string): SuggestedTask {
  return { task: { id: title, title, startDate } as Task, project: INBOX, reason: 'started', date: startDate };
}

const RECENT: RecentNote[] = [{ itemId: 'n1', path: 'Idea.md', title: 'Idea', changedAt: new Date(1) }];
const PINNED: PinnedNote[] = [{ itemId: 'n2', path: 'Plan.md', title: 'Plan' }];

function options(overrides: Partial<TodayOptions> = {}) {
  const asked: string[] = [];
  const base: TodayOptions = {
    workItems: () => ({
      dueBy: (today: string) => {
        asked.push(today);
        return Promise.resolve([due('Late', '2026-12-01', true), due('Now', today, false)]);
      },
      plannedBy: (today: string) => {
        asked.push(`planned ${today}`);
        return Promise.resolve([planned('Earlier', '2026-12-07', true), planned('Planned', today, false)]);
      },
      suggestedFor: (today: string) => {
        asked.push(`suggested ${today}`);
        return Promise.resolve([suggested('Started', '2026-12-01')]);
      },
    }),
    notes: () => ({
      recentNotes: () => Promise.resolve(RECENT),
      pinnedNotes: () => Promise.resolve(PINNED),
    }),
    keys: { requireFullDevice: () => Promise.resolve() },
    clock: new FakeClock(new Date('2026-12-08T23:30:00.000Z')),
    timeZone: 'UTC',
    ...overrides,
  };
  return { base, asked };
}

describe('Today (UC-38, UC-39)', () => {
  it('given a full device, when the day is read, then it has today’s date on the device’s calendar and every section', async () => {
    // Arrange
    const { base, asked } = options();

    // Act
    const day = await new Today(base).read();

    // Assert
    expect(asked).toEqual(['2026-12-08', 'planned 2026-12-08', 'suggested 2026-12-08']);
    expect(day).toEqual({
      date: '2026-12-08',
      due: [due('Late', '2026-12-01', true), due('Now', '2026-12-08', false)],
      milestones: [],
      planned: [planned('Earlier', '2026-12-07', true), planned('Planned', '2026-12-08', false)],
      suggestions: [suggested('Started', '2026-12-01')],
      recentNotes: RECENT,
      pinnedNotes: PINNED,
    });
  });

  it('given the projects’ milestones, when the day is read, then the milestones due by that day are a section of their own (UC-65, FR-TD-02)', async () => {
    // Arrange
    const days: string[] = [];
    const listed = [{ overdue: true }] as unknown as DueMilestone[];
    const { base } = options({
      milestones: () => ({
        dueBy: (today: string) => {
          days.push(today);
          return Promise.resolve(listed);
        },
      }),
    });

    // Act
    const day = await new Today(base).read();

    // Assert
    expect(days).toEqual(['2026-12-08']);
    expect(day.milestones).toBe(listed);
  });

  it('given a device whose calendar is already the next day, when the day is read, then the due tasks are those of its day', async () => {
    // Arrange
    const { base, asked } = options({ timeZone: 'Asia/Tokyo' });

    // Act
    const day = await new Today(base).read();

    // Assert
    expect(day.date).toBe('2026-12-09');
    expect(asked).toEqual(['2026-12-09', 'planned 2026-12-09', 'suggested 2026-12-09']);
  });

  it('given an agent device, when the day is read, then its due, planned and suggested tasks come and its notes sections are null, never read', async () => {
    // Arrange
    let notesRead = false;
    const { base } = options({
      keys: { requireFullDevice: () => Promise.reject(new AgentDeviceRefusedError('no notes')) },
      notes: () => {
        notesRead = true;
        throw new Error('an agent device reads no notes');
      },
    });

    // Act
    const day = await new Today(base).read();

    // Assert
    expect(day.due).toHaveLength(2);
    expect(day.planned).toHaveLength(2);
    expect(day.suggestions).toHaveLength(1);
    expect(day.recentNotes).toBeNull();
    expect(day.pinnedNotes).toBeNull();
    expect(notesRead).toBe(false);
  });

  it('given a device without the notes, when the day is read, then its notes sections are null', async () => {
    // Arrange
    const { base } = options({ notes: null });

    // Act
    const day = await new Today(base).read();

    // Assert
    expect(day.recentNotes).toBeNull();
    expect(day.pinnedNotes).toBeNull();
  });

  it('given a device without the vault’s keys, when the day is read, then it says the vault is locked before reading anything', async () => {
    // Arrange
    const { base, asked } = options({ keys: { requireFullDevice: () => Promise.reject(new VaultLockedError()) } });

    // Act
    const reading = new Today(base).read();

    // Assert
    await expect(reading).rejects.toBeInstanceOf(VaultLockedError);
    expect(asked).toEqual([]);
  });

  it('given a failure other than an agent device’s refusal, when the day is read, then it fails', async () => {
    // Arrange
    const { base } = options({ keys: { requireFullDevice: () => Promise.reject(new Error('storage')) } });

    // Act
    const reading = new Today(base).read();

    // Assert
    await expect(reading).rejects.toThrow('storage');
  });
});

describe('msUntilNextDay (UC-38 AF-03)', () => {
  it.each([
    ['2026-12-08T23:30:00.000Z', 'UTC', 30 * 60_000],
    ['2026-12-08T00:00:00.000Z', 'UTC', 24 * 3_600_000],
    ['2026-12-08T23:59:59.999Z', 'UTC', 1],
    ['2026-12-08T14:00:00.000Z', 'Asia/Tokyo', 60 * 60_000],
    // The night the clocks go back in New York: 25 hours from one midnight to the next.
    ['2026-11-01T04:00:00.000Z', 'America/New_York', 25 * 3_600_000],
    // And forward: 23.
    ['2026-03-08T05:00:00.000Z', 'America/New_York', 23 * 3_600_000],
  ])('given %s in %s, when the time to the next day is asked, then it is %d ms', (now, timeZone, expected) => {
    // Act
    const ms = msUntilNextDay(new Date(now), timeZone);

    // Assert
    expect(ms).toBe(expected);
  });
});
