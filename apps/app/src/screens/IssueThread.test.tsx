import type { Comment } from '@mosaic/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { CommentProblem, CommentsState } from '../stores/comments-store';
import { DELETE_NOTICE, IssueThread } from './IssueThread';

// UC-64 on screen: an issue's thread in its detail, its comments in order with their devices, an agent device's marked,
// their times, whether edited, and their Markdown rendered as a note's is (step 1); a comment written from the box
// (steps 2 and 3), its refusal said under it (AF-01); Edit and Delete only on the comments this device may change, a
// deletion once confirmed, Cancel changing nothing (step 4).

afterEach(cleanup);

function comment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 'c1',
    issueId: 'i1',
    body: 'I can take this.',
    device: { id: 'd1', name: 'Laptop', agent: false, current: true },
    createdAt: new Date('2026-12-08T09:00:00Z'),
    editedAt: null,
    mayChange: true,
    ...overrides,
  };
}

function storeWith(comments: Comment[] | null, problem: CommentProblem | null = null) {
  const actions = {
    open: vi.fn<CommentsState['open']>(() => Promise.resolve()),
    add: vi.fn<CommentsState['add']>(() => Promise.resolve(true)),
    edit: vi.fn<CommentsState['edit']>(() => Promise.resolve(true)),
    remove: vi.fn<CommentsState['remove']>(() => Promise.resolve(true)),
    clearProblem: vi.fn(),
    close: vi.fn(),
  };
  const store = createStore<CommentsState>()(() => ({
    available: true,
    issueId: 'i1',
    comments,
    saving: false,
    problem,
    ...actions,
  }));
  return { store, actions };
}

describe('the issue thread', () => {
  it('given comments, when shown, then each says its device, an agent marked, its time, whether edited, and its Markdown', () => {
    // Arrange
    const { store, actions } = storeWith([
      comment(),
      comment({
        id: 'c2',
        body: '## Triage\n\nA **duplicate**.',
        device: { id: 'd2', name: 'Triage bot', agent: true, current: false },
        createdAt: new Date('2026-12-08T10:00:00Z'),
        editedAt: new Date('2026-12-08T11:00:00Z'),
        mayChange: false,
      }),
    ]);

    // Act
    render(<IssueThread store={store} issueId="i1" />);

    // Assert
    expect(actions.open).toHaveBeenCalledWith('i1');
    const items = within(screen.getByRole('list', { name: 'Thread' })).getAllByRole('listitem');
    expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([
      'Comment by Laptop (this device)',
      'Comment by Triage bot, an agent device',
    ]);
    expect(items[0]?.querySelector('time')?.getAttribute('dateTime')).toBe('2026-12-08T09:00:00.000Z');
    expect(items[0]?.textContent).not.toContain('edited');
    const second = within(items[1] ?? document.body);
    expect(second.getByRole('heading', { name: 'Triage' })).toBeDefined();
    expect(second.getByText('duplicate').tagName).toBe('STRONG');
    expect(items[1]?.textContent).toContain('edited');
    expect(within(items[0] ?? document.body).getByRole('button', { name: 'Edit' })).toBeDefined();
    expect(second.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(second.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('given no comments, when shown, then it says so and offers the box', () => {
    // Arrange
    const { store } = storeWith([]);

    // Act
    render(<IssueThread store={store} issueId="i1" />);

    // Assert
    expect(screen.getByText('No comments yet.')).toBeDefined();
    expect(screen.getByRole('textbox', { name: 'New comment' })).toBeDefined();
  });

  it('given text in the box, when Comment is pressed, then it is written and the box emptied (steps 2 and 3)', async () => {
    // Arrange
    const { store, actions } = storeWith([]);
    render(<IssueThread store={store} issueId="i1" />);
    const box = screen.getByRole('textbox', { name: 'New comment' });

    // Act
    await userEvent.type(box, 'Looks good');
    await userEvent.click(screen.getByRole('button', { name: 'Comment' }));

    // Assert
    expect(actions.add).toHaveBeenCalledWith('Looks good');
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('given a refusal of the new comment, when shown, then it is said under the box (AF-01)', () => {
    // Arrange
    const { store } = storeWith([], { of: 'new', message: 'A comment needs some text.' });

    // Act
    render(<IssueThread store={store} issueId="i1" />);

    // Assert
    const box = screen.getByRole('textbox', { name: 'New comment' });
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(box.getAttribute('aria-describedby')).toContain('-error');
    expect(screen.getByText('A comment needs some text.')).toBeDefined();
  });

  it('given a comment of this device, when edited, then its new text is saved (step 4)', async () => {
    // Arrange
    const { store, actions } = storeWith([comment()]);
    render(<IssueThread store={store} issueId="i1" />);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Comment' });
    await userEvent.clear(box);
    await userEvent.type(box, 'I can take it.');
    await userEvent.click(screen.getByRole('button', { name: 'Save the comment' }));

    // Assert
    expect(actions.edit).toHaveBeenCalledWith('c1', 'I can take it.');
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();
  });

  it('given Delete, when the question is cancelled, then nothing is deleted; when confirmed, then the comment is (step 4)', async () => {
    // Arrange
    const { store, actions } = storeWith([comment()]);
    render(<IssueThread store={store} issueId="i1" />);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const question = screen.getByRole('alertdialog', { name: 'Delete this comment?' });
    expect(within(question).getByText(DELETE_NOTICE)).toBeDefined();
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    const cancelled = actions.remove.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete the comment' }));

    // Assert
    expect(cancelled).toBe(0);
    expect(actions.remove).toHaveBeenCalledExactlyOnceWith('c1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('given no vault, when shown, then there is no thread', () => {
    // Arrange
    const { store } = storeWith(null);
    store.setState({ available: false });

    // Act
    render(<IssueThread store={store} issueId="i1" />);

    // Assert
    expect(screen.queryByRole('region', { name: 'Comments' })).toBeNull();
  });
});

describe('the look of the thread', () => {
  it('given a comment to delete, when asked, then its own actions are quiet and only what confirms is destructive', async () => {
    // Arrange
    const { store } = storeWith([comment()]);
    render(<IssueThread store={store} issueId="i1" />);
    const rows = ['Edit', 'Delete'].map((name) => screen.getByRole('button', { name }));

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));

    // Assert
    expect(rows.map((button) => [...button.classList])).toEqual([['button-quiet'], ['button-quiet']]);
    expect([...screen.getByRole('button', { name: 'Delete the comment' }).classList]).toEqual(['button-danger']);
    expect(document.querySelectorAll('.button-danger')).toHaveLength(1);
  });

  it('given no comments, when it says so, then it is a state line', () => {
    // Arrange
    const { store } = storeWith([]);

    // Act
    render(<IssueThread store={store} issueId="i1" />);

    // Assert
    expect([...screen.getByText('No comments yet.').classList]).toEqual(['state-note']);
  });
});
