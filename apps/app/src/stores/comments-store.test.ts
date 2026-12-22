import { MAX_COMMENT_LENGTH, type Task } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createCommentsStore } from './comments-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-64: an issue's thread opened in its detail, its comments in the order they were written with their devices, an
// agent device's marked (step 1); a comment written (steps 2 and 3), edited and deleted (step 4), the thread read again
// after each; an empty or too long comment refused, said under the box (AF-01); what another device wrote or changed
// shown once a sync brought it.

const PHONE = 'f0e1d2c3-0000-4000-8000-000000000001';
const BOT = 'f0e1d2c3-0000-4000-8000-000000000002';
let device: ProjectsDevice;
let issue: Task;

beforeEach(async () => {
  device = await projectsDevice({
    devices: { [PHONE]: { name: 'Phone', kind: 'Full' }, [BOT]: { name: 'Triage bot', kind: 'Agent' } },
  });
  await device.makeInbox();
  await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
});

afterEach(() => {
  device.close();
});

function storeOf(sync: FakeProjectsSync | null = null) {
  return createCommentsStore({ comments: () => device.comments, sync });
}

describe('the comments store', () => {
  it('given comments of this and other devices, when the thread opens, then it holds them in order, each with its device', async () => {
    // Arrange
    await device.comments.add(issue.id, 'I can take this.');
    await device.commentsAs(BOT).add(issue.id, 'Triaged: a **duplicate**.');
    await device.commentsAs(PHONE).add(issue.id, 'Thanks.');
    const store = storeOf();

    // Act
    await store.getState().open(issue.id);

    // Assert
    expect(
      store.getState().comments?.map((comment) => [comment.body, comment.device.name, comment.device.agent]),
    ).toEqual([
      ['I can take this.', 'This laptop', false],
      ['Triaged: a **duplicate**.', 'Triage bot', true],
      ['Thanks.', 'Phone', false],
    ]);
    expect(store.getState().comments?.every((comment) => comment.mayChange)).toBe(true);
    expect(store.getState().problem).toBeNull();
  });

  it('given an issue with no comment, when a comment is written, then it shows at the end of the thread (steps 2 and 3)', async () => {
    // Arrange
    const store = storeOf();
    await store.getState().open(issue.id);

    // Act
    const added = await store.getState().add('## Steps\n\n1. Open the app');

    // Assert
    expect(added).toBe(true);
    expect(store.getState().comments).toMatchObject([
      { issueId: issue.id, body: '## Steps\n\n1. Open the app', device: { current: true }, editedAt: null },
    ]);
    expect(store.getState().saving).toBe(false);
  });

  it.each([
    ['an empty comment', '  \n ', 'A comment needs some text.'],
    ['a comment too long', 'x'.repeat(MAX_COMMENT_LENGTH + 1), 'at most 65,536 characters'],
  ])('given %s, when written, then it is refused under the box and nothing is saved (AF-01)', async (_, body, said) => {
    // Arrange
    const store = storeOf();
    await store.getState().open(issue.id);

    // Act
    const added = await store.getState().add(body);

    // Assert
    expect(added).toBe(false);
    expect(store.getState().problem).toEqual({ of: 'new', message: expect.stringContaining(said) as unknown });
    expect(await device.comments.of(issue.id)).toEqual([]);
  });

  it('given a comment, when edited, then the thread shows its new text, said to be edited (step 4)', async () => {
    // Arrange
    const comment = await device.comments.add(issue.id, 'I can take this.');
    const store = storeOf();
    await store.getState().open(issue.id);

    // Act
    const edited = await store.getState().edit(comment.id, 'I can take it.');

    // Assert
    expect(edited).toBe(true);
    expect(store.getState().comments).toMatchObject([{ id: comment.id, body: 'I can take it.' }]);
    expect(store.getState().comments?.[0]?.editedAt).not.toBeNull();
  });

  it('given a comment edited empty, when saved, then it is refused under that comment (AF-01)', async () => {
    // Arrange
    const comment = await device.comments.add(issue.id, 'I can take this.');
    const store = storeOf();
    await store.getState().open(issue.id);

    // Act
    const edited = await store.getState().edit(comment.id, '');

    // Assert
    expect(edited).toBe(false);
    expect(store.getState().problem).toEqual({ of: { comment: comment.id }, message: 'A comment needs some text.' });
    expect(store.getState().comments).toMatchObject([{ body: 'I can take this.' }]);
  });

  it('given another device’s comment, when deleted, then it leaves the thread at once (step 4)', async () => {
    // Arrange
    await device.comments.add(issue.id, 'I can take this.');
    const other = await device.commentsAs(PHONE).add(issue.id, 'Me too.');
    const store = storeOf();
    await store.getState().open(issue.id);

    // Act
    const removed = await store.getState().remove(other.id);

    // Assert
    expect(removed).toBe(true);
    expect(store.getState().comments?.map((comment) => comment.body)).toEqual(['I can take this.']);
  });

  it('given the thread open, when a sync brought another device’s comment, then it shows', async () => {
    // Arrange
    const sync = new FakeProjectsSync();
    const store = storeOf(sync);
    await store.getState().open(issue.id);
    await device.commentsAs(PHONE).add(issue.id, 'From the phone.');

    // Act
    sync.synced(new Date('2026-12-12T10:00:00Z'));

    // Assert
    await expect.poll(() => store.getState().comments?.map((comment) => comment.body)).toEqual(['From the phone.']);
  });

  it('given the thread open, when closed, then nothing of it stays', async () => {
    // Arrange
    await device.comments.add(issue.id, 'I can take this.');
    const store = storeOf();
    await store.getState().open(issue.id);

    // Act
    store.getState().close();

    // Assert
    expect(store.getState()).toMatchObject({ issueId: null, comments: null, problem: null, saving: false });
  });

  it('given no vault, when the thread opens, then it is not available and nothing is read', async () => {
    // Arrange
    const store = createCommentsStore({ comments: null, sync: null });

    // Act
    await store.getState().open(issue.id);
    const added = await store.getState().add('Hello');

    // Assert
    expect(store.getState()).toMatchObject({ available: false, comments: null });
    expect(added).toBe(false);
  });
});
