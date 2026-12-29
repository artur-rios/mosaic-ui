import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { EventFormOpen, EventFormProblem, EventFormState, EventFormValues } from '../stores/event-form-store';
import { EventDialog, REMINDER_NOTICE } from './EventDialog';

// UC-41 on screen: the event's dialog, its form (step 1: title, all day or a start and an end, place, notes, reminders,
// repeat), saving it (step 2), the refusals under their fields (AF-01), deleting it to the Trash (AF-02), and for an
// occurrence of a repeating event, "this occurrence or the whole series" (AF-03). It says which devices remind.

const VALUES: EventFormValues = {
  title: '',
  allDay: false,
  date: '2030-01-07',
  start: '2030-01-07T09:00',
  end: '2030-01-07T10:00',
  place: '',
  notes: '',
  reminders: [],
  repeat: null,
};

const NEW: EventFormOpen = { eventId: null, occurrence: null, repeating: false, repeatText: null, values: VALUES };

const STANDUP: EventFormOpen = {
  eventId: 'e1',
  occurrence: '2030-01-14T09:00:00.000Z',
  repeating: true,
  repeatText: 'Every week on Mon',
  values: {
    ...VALUES,
    title: 'Standup',
    start: '2030-01-14T09:00',
    end: '2030-01-14T09:15',
    date: '2030-01-14',
    place: 'Room 2',
    reminders: [10],
    repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'never' } },
  },
};

function show(open: EventFormOpen | null, state: { problem?: EventFormProblem | null; gone?: boolean } = {}) {
  const actions = {
    startNew: vi.fn<EventFormState['startNew']>(),
    openEvent: vi.fn<EventFormState['openEvent']>(() => Promise.resolve()),
    save: vi.fn<EventFormState['save']>(() => Promise.resolve(true)),
    remove: vi.fn<EventFormState['remove']>(() => Promise.resolve(true)),
    close: vi.fn(),
    forget: vi.fn(),
  };
  const store = createStore<EventFormState>()(() => ({
    available: true,
    open,
    gone: state.gone ?? false,
    saving: false,
    problem: state.problem ?? null,
    ...actions,
  }));
  render(<EventDialog store={store} />);
  return actions;
}

const savedValues = (save: ReturnType<typeof show>['save']) => save.mock.calls[0]?.[0];

describe('EventDialog: a new event (UC-41 steps 1 and 2)', () => {
  it('given a new event, when shown, then it has the form’s fields and says which devices remind', () => {
    // Act
    show(NEW);

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'New event' });
    for (const name of ['Title', 'Start', 'End', 'Place', 'Notes', 'Add a reminder', 'Repeats']) {
      expect(within(dialog).getByLabelText(name)).toBeTruthy();
    }
    expect(within(dialog).getByRole('checkbox', { name: 'All day' })).toBeTruthy();
    expect(within(dialog).getByText(REMINDER_NOTICE)).toBeTruthy();
    expect(REMINDER_NOTICE).toBe('Reminders appear on Android, and on the desktop and web while Mosaic is open.');
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('given the form filled with a place, a reminder and a weekly repeat on two days ending after 5 times, when saved, then the store gets those values', async () => {
    // Arrange
    const { save } = show(NEW);

    // Act
    await userEvent.type(screen.getByLabelText('Title'), 'Standup');
    await userEvent.type(screen.getByLabelText('Place'), 'Room 2');
    await userEvent.selectOptions(screen.getByLabelText('Add a reminder'), '10 minutes before');
    await userEvent.selectOptions(screen.getByLabelText('Repeats'), 'Weekly');
    await userEvent.clear(screen.getByLabelText('Every'));
    await userEvent.type(screen.getByLabelText('Every'), '2');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Wed' }));
    await userEvent.click(screen.getByRole('radio', { name: 'After' }));
    await userEvent.clear(screen.getByLabelText('Times'));
    await userEvent.type(screen.getByLabelText('Times'), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    // Assert
    expect(save).toHaveBeenCalledOnce();
    expect(savedValues(save)).toEqual({
      ...VALUES,
      title: 'Standup',
      place: 'Room 2',
      reminders: [10],
      repeat: { frequency: 'weekly', interval: 2, weekdays: ['mon', 'wed'], ends: { kind: 'after', count: 5 } },
    });
    expect(save.mock.calls[0]?.[1]).toBe('series');
  });

  it('given All day chosen, when saved, then the event takes its day; a monthly repeat until a day says on which day of the month', async () => {
    // Arrange
    const { save } = show(NEW);

    // Act
    await userEvent.type(screen.getByLabelText('Title'), 'Rent');
    await userEvent.click(screen.getByRole('checkbox', { name: 'All day' }));
    await userEvent.selectOptions(screen.getByLabelText('Repeats'), 'Monthly');
    const hint = screen.getByText('On day 7 of each month.');
    await userEvent.click(screen.getByRole('radio', { name: 'On' }));
    await userEvent.type(screen.getByLabelText('Last day'), '2030-12-31');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    // Assert
    expect(hint).toBeTruthy();
    expect(screen.queryByLabelText('Start')).toBeNull();
    expect(savedValues(save)).toMatchObject({
      title: 'Rent',
      allDay: true,
      date: '2030-01-07',
      repeat: { frequency: 'monthly', interval: 1, weekdays: [], ends: { kind: 'on', date: '2030-12-31' } },
    });
  });

  it('given reminders, when one is removed, then it is not saved', async () => {
    // Arrange
    const { save } = show({ ...NEW, values: { ...VALUES, title: 'x', reminders: [0, 60, 1440] } });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Remove the reminder 1 hour before' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    // Assert
    expect(screen.getByText('At the start')).toBeTruthy();
    expect(screen.getByText('1 day before')).toBeTruthy();
    expect(savedValues(save)?.reminders).toEqual([0, 1440]);
  });

  it('given a refusal of the title, when shown, then it is said under the title (AF-01)', () => {
    // Act
    show(NEW, { problem: { field: 'title', message: 'An event needs a title.' } });

    // Assert
    const title = screen.getByLabelText('Title');
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('An event needs a title.').id).toBe(title.getAttribute('aria-describedby'));
  });
});

describe('EventDialog: an event open (UC-41 FR-CA-03, AF-02, AF-03)', () => {
  it('given an occurrence of a repeating event, when shown, then it says how it repeats', () => {
    // Act
    show(STANDUP);

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'Event Standup' });
    expect(within(dialog).getByText('Repeats every week on Mon.')).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Repeats').value).toBe('weekly');
  });

  it('given an occurrence changed, when saved, then it asks this occurrence or the whole series, and saves as answered', async () => {
    // Arrange
    const { save } = show(STANDUP);
    await userEvent.clear(screen.getByLabelText('Title'));
    await userEvent.type(screen.getByLabelText('Title'), 'Late standup');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const question = screen.getByRole('alertdialog', { name: 'Change this occurrence or the whole series?' });
    await userEvent.click(within(question).getByRole('button', { name: 'This occurrence' }));

    // Assert
    expect(save).toHaveBeenCalledOnce();
    expect(savedValues(save)?.title).toBe('Late standup');
    expect(save.mock.calls[0]?.[1]).toBe('this');
  });

  it('given the repeat changed on an occurrence, when saved, then only the whole series can be changed', async () => {
    // Arrange
    const { save } = show(STANDUP);
    await userEvent.selectOptions(screen.getByLabelText('Repeats'), 'Does not repeat');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const question = screen.getByRole('alertdialog', { name: 'Change this occurrence or the whole series?' });
    const self = within(question).getByRole<HTMLButtonElement>('button', { name: 'This occurrence' });
    await userEvent.click(within(question).getByRole('button', { name: 'The whole series' }));

    // Assert
    expect(self.disabled).toBe(true);
    expect(within(question).getByText('A change to the repeat is the whole series’.')).toBeTruthy();
    expect(savedValues(save)?.repeat).toBeNull();
    expect(save.mock.calls[0]?.[1]).toBe('series');
  });

  it('given an occurrence, when deleted, then it asks this occurrence or the whole series, and Cancel deletes nothing', async () => {
    // Arrange
    const { remove } = show(STANDUP);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const question = screen.getByRole('alertdialog', { name: 'Delete this occurrence or the whole series?' });
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const said = screen.getByRole('alertdialog').textContent;
    await userEvent.click(screen.getByRole('button', { name: 'The whole series' }));

    // Assert
    expect(remove).toHaveBeenCalledExactlyOnceWith('series');
    expect(said).toContain('This occurrence is skipped. The whole series goes to the Trash, its reminders with it.');
  });

  it('given an event that does not repeat, when deleted, then it goes to the Trash without a question', async () => {
    // Arrange
    const { remove } = show({ ...STANDUP, occurrence: null, repeating: false, repeatText: null });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));

    // Assert
    expect(remove).toHaveBeenCalledExactlyOnceWith('series');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('given a rule the form cannot show, when shown, then it says Custom repeat, and saving keeps it', async () => {
    // Arrange
    const { save } = show({
      ...STANDUP,
      occurrence: null,
      repeatText: 'Custom repeat',
      values: { ...STANDUP.values, repeat: 'custom' },
    });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    // Assert
    expect(screen.getByLabelText<HTMLSelectElement>('Repeats').value).toBe('custom');
    expect(screen.getByRole('option', { name: 'Custom repeat' })).toBeTruthy();
    expect(savedValues(save)?.repeat).toBe('custom');
  });

  it('given the event gone, when shown, then it says so and Close closes it', async () => {
    // Arrange
    const { close } = show(null, { gone: true });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Assert
    expect(screen.getByText('This event is no longer there: it was deleted, here or on another device.')).toBeTruthy();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('EventDialog, its look', () => {
  it.each([
    ['a repeating event', STANDUP],
    ['one that does not repeat', { ...STANDUP, occurrence: null, repeating: false, repeatText: null }],
  ])('given %s, when shown, then Delete is its one destructive button', (_, open) => {
    // Act
    show(open);

    // Assert
    expect([...document.querySelectorAll('.button-danger')].map(({ textContent }) => textContent)).toEqual(['Delete']);
    // Outlined there (base.css), beside the filled Save.
    expect(document.querySelector('.event-form > .shell-dialog-actions > .button-danger')).not.toBeNull();
  });

  it('given the question of a deletion, when asked, then its answers weigh the same', async () => {
    // Arrange
    show(STANDUP);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));

    // Assert
    const answers = within(screen.getByRole('alertdialog')).getAllByRole('button');
    expect(answers.map(({ className }) => className)).toEqual(['', '', '']);
  });

  it('given a reminder, when listed, then what removes it is quiet', () => {
    // Act
    show(STANDUP);

    // Assert
    const remove = screen.getByRole('button', { name: 'Remove the reminder 10 minutes before' });
    expect([...remove.classList]).toEqual(['button-quiet']);
  });
});
