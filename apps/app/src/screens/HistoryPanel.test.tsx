import type { HistoryLine, ProjectDeletion } from '@mosaic/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { summaryOf, type HistoryQuestion, type HistoryState, type HistorySubject } from '../stores/history-store';
import { HistoryButton, HistoryPanel } from './HistoryPanel';

// UC-69 on screen: the history panel lists an item's history, newest first, each entry's device, an agent's marked and a
// removed one named so, its time, its fields old → new, and an Undo button named for it (steps 1 and 2, FR-HI-02); a
// device's changes name their items, linking those that are here (FR-HI-03); Show more; AF-01's question with each
// field's value now and restored, Restore anyway and Cancel; a deletion confirmed; each undo and refusal announced.

afterEach(cleanup);

const AT = new Date('2030-03-04T10:00:00Z');

function line(overrides: Partial<HistoryLine> = {}): HistoryLine {
  return {
    id: 'e1aaaaaa-0000-4000-8000-000000000000',
    item: {
      id: 't1',
      kind: 'task',
      name: 'Paint',
      exists: true,
      inTrash: false,
      projectId: 'p1',
      projectKey: 'home',
      number: null,
      issueId: null,
    },
    device: { id: 'd1', name: 'Laptop', agent: false, removed: false, current: true },
    at: AT,
    action: 'changed',
    undoing: 'changes',
    changes: [{ field: 'title', label: 'Title', old: 'Paint', new: 'Paint the hall' }],
    raw: {},
    comment: null,
    undoes: null,
    undoneBy: null,
    ...overrides,
  };
}

function storeWith(
  entries: HistoryLine[],
  {
    subject = { kind: 'item', id: 't1', title: 'Paint the hall' },
    more = false,
    question = null,
    notice = null,
  }: {
    subject?: HistorySubject;
    more?: boolean;
    question?: HistoryQuestion | null;
    notice?: HistoryState['notice'];
  } = {},
) {
  const actions = {
    open: vi.fn<HistoryState['open']>(() => Promise.resolve()),
    showMore: vi.fn<HistoryState['showMore']>(() => Promise.resolve()),
    undo: vi.fn<HistoryState['undo']>(() => Promise.resolve(true)),
    restoreAnyway: vi.fn<HistoryState['restoreAnyway']>(() => Promise.resolve(true)),
    confirmDelete: vi.fn<HistoryState['confirmDelete']>(() => Promise.resolve(true)),
    pickProject: vi.fn<HistoryState['pickProject']>(() => Promise.resolve(true)),
    cancel: vi.fn(),
    close: vi.fn(),
  };
  const store = createStore<HistoryState>()(() => ({
    available: true,
    subject,
    entries,
    more,
    undoing: null,
    question,
    notice,
    ...actions,
  }));
  return { store, actions };
}

function shown(store: ReturnType<typeof storeWith>['store']) {
  const router = createMemoryRouter([{ path: '*', element: <HistoryPanel store={store} /> }]);
  render(<RouterProvider router={router} />);
}

describe('the history panel', () => {
  it("given an item's entries, when shown, then each says what it did, by which device and when, and Undo is named for it", async () => {
    // Arrange
    const agentChange = line({
      id: 'e2bbbbbb-0000-4000-8000-000000000000',
      device: { id: 'd2', name: 'Build agent', agent: true, removed: false, current: false },
    });
    const removedChange = line({
      id: 'e3cccccc-0000-4000-8000-000000000000',
      action: 'created',
      device: { id: 'd3', name: 'another device', agent: false, removed: true, current: false },
      undoneBy: { id: 'e4', at: AT, device: { id: 'd1', name: 'Laptop', agent: false, removed: false, current: true } },
    });
    const { store, actions } = storeWith([line(), agentChange, removedChange], { more: true });

    // Act
    shown(store);

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'History of “Paint the hall”' });
    expect(document.activeElement).toBe(within(dialog).getByRole('heading', { name: 'History of “Paint the hall”' }));
    const items = within(screen.getByRole('list', { name: 'Changes, newest first' })).getAllByRole('listitem', {
      name: undefined,
    });
    const entries = items.filter((item) => item.classList.contains('history-entry'));
    expect(entries).toHaveLength(3);
    expect(entries[0]?.textContent).toContain('Changed by Laptop (this device)');
    expect(entries[0]?.querySelector('time')?.getAttribute('dateTime')).toBe('2030-03-04T10:00:00.000Z');
    expect(within(entries[0] ?? document.body).getByRole('list', { name: 'Fields changed' }).textContent).toBe(
      'Title: Paint → Paint the hall',
    );
    expect(entries[1]?.textContent).toContain('Build agent (agent device)');
    expect(entries[2]?.textContent).toContain('by a removed device');
    expect(entries[2]?.textContent).toContain('Undone by Laptop (this device)');
    await userEvent.click(screen.getByRole('button', { name: `Undo ${summaryOf(agentChange)} (e2bbbbbb)` }));
    expect(actions.undo).toHaveBeenCalledWith(agentChange.id);
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(actions.showMore).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Laptop (this device): changes by this device' }));
    expect(actions.open).toHaveBeenCalledWith({ kind: 'device', id: 'd1', name: 'Laptop' });
  });

  it("given a device's changes, when shown, then each names its item, linking it when it is here", () => {
    // Arrange
    const issue = line({
      item: { ...line().item, id: 'i1', kind: 'issue', name: 'Fix the login', number: 12, projectKey: 'app' },
    });
    const gone = line({ id: 'e5', item: { ...line().item, id: 't9', name: 'Sand', exists: false } });
    const { store } = storeWith([issue, gone], { subject: { kind: 'device', id: 'd1', name: 'Laptop' } });

    // Act
    shown(store);

    // Assert
    expect(screen.getByRole('heading', { name: 'Changes by Laptop' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Issue app#12 “Fix the login”' }).getAttribute('href')).toBe('/tasks/i1');
    expect(screen.getByText('Task “Sand” (no longer here)')).toBeDefined();
  });

  it('given fields changed since, when asked, then each field shows its value now and restored, Restore anyway restores and Cancel keeps (AF-01)', async () => {
    // Arrange
    const entry = line();
    const { store, actions } = storeWith([entry], {
      question: {
        kind: 'changed-since',
        entry,
        fields: [{ field: 'title', label: 'Title', current: 'Paint it all', restored: 'Paint' }],
      },
    });

    // Act
    shown(store);

    // Assert
    const dialog = screen.getByRole('alertdialog', { name: 'Changed since this change' });
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(within(dialog).getByRole('row', { name: 'Title Paint it all Paint' })).toBeDefined();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore anyway' }));
    expect(actions.restoreAnyway).toHaveBeenCalledOnce();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(actions.cancel).toHaveBeenCalledOnce();
  });

  it("given a project's creation undone, when its deletion is asked, then where its tasks go is chosen", async () => {
    // Arrange
    const entry = line({
      action: 'created',
      undoing: 'deletes',
      item: { ...line().item, kind: 'project', name: 'Home' },
    });
    const deletion = {
      project: { id: 'p1', kind: 'Normal', name: 'Home', key: 'home' },
      held: { workItems: 2, milestones: 0 },
      moveTargets: [],
    } as unknown as ProjectDeletion;
    const { store, actions } = storeWith([entry], { question: { kind: 'delete', entry, deletion } });

    // Act
    shown(store);
    const dialog = screen.getByRole('alertdialog', { name: 'Undoing this change deletes the project “Home”' });
    expect([...within(dialog).getByRole('button', { name: 'Delete' }).classList]).toContain('button-danger');
    expect([...within(dialog).getByRole('button', { name: 'Cancel' }).classList]).not.toContain('button-danger');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Delete them with it' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    expect(within(dialog).getByText('The project holds 2 tasks')).toBeDefined();
    expect(actions.confirmDelete).toHaveBeenCalledWith({ workItems: 'trash' });
  });

  it('given an undo done and one refused, when shown, then the first is a status, the second an alert', () => {
    // Arrange
    const done = storeWith([line()], { notice: { kind: 'done', message: 'Undid “Changed Title”.' } });
    shown(done.store);
    const status = screen.getByRole('status').textContent;
    cleanup();
    const refused = storeWith([line()], { notice: { kind: 'problem', message: 'Not undone: a milestone is gone.' } });

    // Act
    shown(refused.store);

    // Assert
    expect(status).toBe('Undid “Changed Title”.');
    expect(screen.getByRole('alert').textContent).toBe('Not undone: a milestone is gone.');
  });

  it('given a history button, when pressed, then the panel opens on its subject; without the store, there is none', async () => {
    // Arrange
    const { store, actions } = storeWith([], { subject: { kind: 'item', id: 'x', title: 'x' } });
    render(
      <HistoryButton store={store} subject={{ kind: 'item', id: 't1', title: 'Paint' }} label="History of Paint" />,
    );
    render(
      <HistoryButton store={undefined} subject={{ kind: 'item', id: 't1', title: 'Paint' }} label="History of none" />,
    );

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'History of Paint' }));

    // Assert
    expect(actions.open).toHaveBeenCalledWith({ kind: 'item', id: 't1', title: 'Paint' });
    expect(screen.queryByRole('button', { name: 'History of none' })).toBeNull();
  });
});
