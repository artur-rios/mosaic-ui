import type { CalendarSubscription } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { SubscriptionProblem, SubscriptionsState } from '../stores/subscriptions-store';
import { NO_SERVER_NOTICE, SubscriptionsDialog, THROUGH_SERVER_NOTICE } from './CalendarSubscriptions';

// UC-43 on screen: the subscribed calendars' dialog lists them with their colors and when each was last refreshed,
// refreshes them (step 5), and subscribes to another from its form (steps 1 to 4), its color preselected; each refusal
// is said by its field. The web version says first that its server sees the calendar on its way (FR-CA-12), and without
// a server, that it cannot subscribe (AF-06).

function subscription(overrides: Partial<CalendarSubscription> = {}): CalendarSubscription {
  return {
    id: 's1',
    name: 'Team',
    address: 'https://calendar.example/private-0f3a/team.ics',
    color: 'green',
    createdAt: new Date('2026-12-08T09:00:00Z'),
    fetched: true,
    refreshedAt: new Date('2026-12-08T09:00:00Z'),
    failedAt: null,
    failure: null,
    outOfDate: false,
    ...overrides,
  };
}

function dialog(
  state: Partial<Omit<SubscriptionsState, 'formProblem'>> & { formProblem?: SubscriptionProblem | null } = {},
) {
  const actions = {
    load: vi.fn<SubscriptionsState['load']>(() => Promise.resolve()),
    subscribe: vi.fn<SubscriptionsState['subscribe']>(() => Promise.resolve(true)),
    refresh: vi.fn<SubscriptionsState['refresh']>(() => Promise.resolve()),
    forget: vi.fn(),
  };
  const store = createStore<SubscriptionsState>()(() => ({
    available: true,
    feeds: 'direct',
    subscriptions: [],
    nextColor: 'gold',
    loadProblem: null,
    saving: false,
    formProblem: null,
    added: null,
    refreshing: false,
    refreshResult: null,
    ...actions,
    ...state,
  }));
  const onClose = vi.fn();
  render(<SubscriptionsDialog store={store} onClose={onClose} />);
  return { store, onClose, ...actions };
}

describe('SubscriptionsDialog (UC-43)', () => {
  it('given subscriptions, when shown, then each is listed with its color in words and its state, never its address; Refresh refreshes them all', async () => {
    // Arrange
    const shown = dialog({
      subscriptions: [
        subscription(),
        subscription({ id: 's2', name: 'Holidays', color: 'red', outOfDate: true }),
        subscription({ id: 's3', name: 'Club', color: 'blue', fetched: false, refreshedAt: null }),
      ],
      refreshResult: 'Refreshed 3 calendars.',
    });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    // Assert
    const items = within(screen.getByRole('list', { name: 'Subscribed calendars' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^TeamGreenRefreshed /u),
      expect.stringMatching(/^HolidaysRedPossibly out of date: last refreshed /u),
      'ClubBlueNot fetched on this device yet',
    ]);
    expect(document.body.textContent).not.toContain('private-0f3a');
    expect(shown.load).toHaveBeenCalledOnce();
    expect(shown.refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe('Refreshed 3 calendars.');
  });

  it('given the form, when filled and submitted, then it subscribes with the name, the address and the color, the first unused preselected', async () => {
    // Arrange
    const shown = dialog();
    const color = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Color' });
    const preselected = color.value;

    // Act
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Team');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Address (https://…)' }),
      'https://calendar.example/a.ics',
    );
    await userEvent.selectOptions(color, 'Indigo');
    await userEvent.click(screen.getByRole('button', { name: 'Subscribe' }));

    // Assert
    expect(preselected).toBe('gold');
    expect(shown.subscribe).toHaveBeenCalledExactlyOnceWith({
      name: 'Team',
      address: 'https://calendar.example/a.ics',
      color: 'indigo',
    });
  });

  it('given the web version, when shown, then the form says the server sees the calendar on its way (FR-CA-12)', () => {
    // Act
    dialog({ feeds: 'server' });

    // Assert
    expect(screen.getByText(THROUGH_SERVER_NOTICE)).toBeTruthy();
    const form = screen.getByRole('form', { name: 'Subscribe to a calendar' });
    expect(form.getAttribute('aria-describedby')).toBe(screen.getByText(THROUGH_SERVER_NOTICE).id);
  });

  it('given the web version without a server, when shown, then it says no calendar can be fetched, the form disabled (AF-06)', () => {
    // Act
    dialog({ feeds: 'none' });

    // Assert
    expect(screen.getByRole('note').textContent).toBe(NO_SERVER_NOTICE);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Subscribe' }).disabled).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Name' }).matches(':disabled')).toBe(true);
  });

  it('given a refusal of the address, when shown, then it is said under the address; one of the form over it', () => {
    // Act
    dialog({ formProblem: { field: 'address', message: "The calendar's server could not be reached." } });

    // Assert
    const address = screen.getByRole('textbox', { name: 'Address (https://…)' });
    expect(address.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(address.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      "The calendar's server could not be reached.",
    );
  });

  it('given the dialog, when Escape or Close is pressed, then it closes', async () => {
    // Arrange
    const shown = dialog();

    // Act
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Assert
    expect(shown.onClose).toHaveBeenCalledTimes(2);
  });
});
