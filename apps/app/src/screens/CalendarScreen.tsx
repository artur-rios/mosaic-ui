import {
  isReschedulable,
  shiftDate,
  type CalendarEntry,
  type CalendarEventEntry,
  type CalendarSubscribedEntry,
  type CalendarWorkItem,
} from '@mosaic/core';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { lanesOf, minutesOf, WORK_ITEM_MINUTES } from '../calendar/layout';
import {
  CALENDAR_VIEWS,
  dayLabel,
  daysBetweenInclusive,
  monthWeeks,
  periodOf,
  periodTitle,
  stepPeriod,
  weekdayName,
  type CalendarView,
} from '../calendar/periods';
import type { CalendarState } from '../stores/calendar-store';
import type { EventFormState } from '../stores/event-form-store';
import type { SubscriptionsState } from '../stores/subscriptions-store';
import { refreshedAtLabel, SubscribedEventDialog, SubscriptionsDialog } from './CalendarSubscriptions';
import { EventDialog } from './EventDialog';
import { projectTaskPathOf } from './paths';
import { issueStateText } from './TaskForm';

/** The subscribed calendars' store where there is none: nothing to list. */
const NO_SUBSCRIPTIONS = createStore<Pick<SubscriptionsState, 'subscriptions'>>()(() => ({ subscriptions: null }));

/** How many entries a day of the month shows before "+N more", which opens the day. */
export const MONTH_DAY_ENTRIES = 3;

const VIEW_NAMES: Record<CalendarView, string> = { month: 'Month', week: 'Week', day: 'Day', agenda: 'Agenda' };

/** What the previous and next controls move by, in their names. */
const STEP_NAMES: Record<CalendarView, string> = { month: 'month', week: 'week', day: 'day', agenda: '31 days' };

/**
 * Each kind of entry in words, for every reader: the color says it too, never alone. A work item is a task (an issue's
 * comes with UC-61), an event of Mosaic's an event (UC-41), a subscribed calendar's a subscribed event (UC-43).
 */
const KIND_NAMES: Record<CalendarEntry['kind'], string> = {
  'work-item': 'Task',
  event: 'Event',
  'subscribed-event': 'Subscribed event',
};

/** The kind of data a work item's entry carries while dragged to another day (UC-42): its key among the entries. */
const DRAGGED_ENTRY = 'application/x-mosaic-calendar-entry';

/** How many days Alt and each arrow key move a focused work item (UC-42): a day left and right, a week up and down. */
const ENTRY_MOVES: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** The keys that move a focused work item, as `aria-keyshortcuts` names them. */
const ENTRY_MOVE_KEYS = 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown';

/**
 * Moving work items to another day (UC-42, FR-CA-07): by dragging an entry onto a day, or by Alt and the arrow keys on a
 * focused one, which `hint`, the id of the calendar's one hint, says; `focus` names the entry that takes the focus back
 * once moved, until `onFocused`.
 */
interface EntryMoves {
  hint: string;
  onMove: (entry: CalendarWorkItem, days: number) => void;
  onDrop: (key: string, date: string) => void;
  focus: string | null;
  onFocused: () => void;
}

/** What makes a day of a view a place to drop a work item on (UC-42): any part of it, its time slots and all-day row too. */
function dropTarget(day: string, moves: EntryMoves) {
  return {
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes(DRAGGED_ENTRY)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }
    },
    onDrop: (event: DragEvent) => {
      const key = event.dataTransfer.getData(DRAGGED_ENTRY);
      if (key !== '') {
        event.preventDefault();
        moves.onDrop(key, day);
      }
    },
  };
}

/** Where following an entry goes (AF-02): a work item opens in its dialog on its board (UC-33; an issue's, UC-62). */
function pathOf(entry: CalendarWorkItem): string {
  return projectTaskPathOf(entry.project.key, entry.id);
}

/** An event's times on its day: from its start to its end, or all day. */
function eventTimes(entry: CalendarEventEntry | CalendarSubscribedEntry): string {
  return entry.time === null ? 'all day' : `${entry.time}–${entry.until ?? ''}`;
}

/**
 * An entry's accessible name (never by color alone): a work item's kind, title, project, time and done state (UC-40), an
 * issue's open or closed and why (UC-63); an
 * event's kind, title, place, times, and whether it repeats (UC-41); a subscribed calendar's event's, its calendar's
 * name after its kind, and whether it may be out of date (UC-43, AF-05).
 */
export function entryLabel(entry: CalendarEntry): string {
  if (entry.kind === 'subscribed-event') {
    return [
      `${KIND_NAMES['subscribed-event']}, ${entry.subscription.name}: ${entry.title}`,
      ...(entry.place === null ? [] : [entry.place]),
      entry.time === null ? 'all day' : `from ${entry.time} to ${entry.until ?? ''}`,
      ...(entry.occurrence === null ? [] : ['repeats']),
      ...(entry.subscription.outOfDate ? ['possibly out of date'] : []),
    ].join(', ');
  }
  if (entry.kind === 'event') {
    return [
      `${KIND_NAMES.event}: ${entry.title}`,
      ...(entry.place === null ? [] : [entry.place]),
      entry.time === null ? 'all day' : `from ${entry.time} to ${entry.until ?? ''}`,
      ...(entry.occurrence === null ? [] : ['repeats']),
    ].join(', ');
  }
  // An issue is named an issue, open or closed with its reason, never done (UC-63).
  const issue = entry.task.kind === 'Issue';
  return [
    `${issue ? 'Issue' : KIND_NAMES[entry.kind]}: ${entry.title}`,
    entry.project.name,
    entry.time === null ? 'all day' : `at ${entry.time}`,
    issue ? issueStateText(entry.task).toLowerCase() : entry.done ? 'done' : 'open',
  ].join(', ');
}

/**
 * An entry's key among a day's: an event's occurrences share its id, so their original starts tell them apart; a
 * subscribed event's id holds its calendar, its UID and its original start already.
 */
function entryKey(entry: CalendarEntry): string {
  return entry.kind === 'event' ? `event:${entry.id}:${entry.occurrence ?? ''}` : `${entry.kind}:${entry.id}`;
}

/**
 * What opening an event does: Mosaic's, its dialog on that occurrence (UC-41 FR-CA-03); a subscribed calendar's, its
 * read-only dialog (UC-43); none without events here.
 */
type OpenEvent = ((entry: CalendarEventEntry | CalendarSubscribedEntry) => void) | null;

/**
 * An entry of the calendar, in its kind's color: a work item's fixed color, muted and struck through when done, the
 * whole a link to it, its time when `withTime`, its title and its project, moved to another day by `moves` (UC-42); an
 * event in the event color, a button that opens it, its times when `withTime`, its title and its place (UC-41), which
 * does not move. Every other kind is added here, not moving either: only a work item does (AF-01).
 */
function EntryLink({
  entry,
  withTime,
  onOpenEvent,
  moves,
}: {
  entry: CalendarEntry;
  withTime: boolean;
  onOpenEvent: OpenEvent;
  moves: EntryMoves;
}) {
  if (isReschedulable(entry)) {
    return <WorkItemLink entry={entry} withTime={withTime} moves={moves} />;
  }
  const subscribed = entry.kind === 'subscribed-event';
  const classes = subscribed
    ? [
        'calendar-entry',
        'calendar-entry-subscribed-event',
        ...(entry.subscription.outOfDate ? ['calendar-entry-out-of-date'] : []),
      ]
    : ['calendar-entry', 'calendar-entry-event'];
  return (
    <button
      type="button"
      className={classes.join(' ')}
      style={
        subscribed
          ? ({ '--calendar-entry-color': `var(--calendar-color-${entry.subscription.color})` } as CSSProperties)
          : undefined
      }
      aria-label={entryLabel(entry)}
      disabled={onOpenEvent === null}
      onClick={() => {
        onOpenEvent?.(entry);
      }}
    >
      {withTime ? (
        <span className="calendar-entry-time">{entry.time === null ? 'All day' : eventTimes(entry)}</span>
      ) : null}
      <span className="calendar-entry-title">{entry.title}</span>
      {entry.place === null ? null : <span className="calendar-entry-project">{entry.place}</span>}
    </button>
  );
}

/**
 * A work item's entry (UC-40): a link to it, dragged onto another day carrying its key, or moved by Alt and an arrow key
 * while focused (UC-42); it takes the focus back when `moves.focus` names it, after a move took it to another day.
 */
function WorkItemLink({ entry, withTime, moves }: { entry: CalendarWorkItem; withTime: boolean; moves: EntryMoves }) {
  const link = useRef<HTMLAnchorElement>(null);
  const key = entryKey(entry);
  const focused = moves.focus === key;
  const { onFocused } = moves;
  useEffect(() => {
    if (focused) {
      link.current?.focus();
      onFocused();
    }
  }, [focused, onFocused]);
  const classes = ['calendar-entry', `calendar-entry-${entry.kind}`, ...(entry.done ? ['calendar-entry-done'] : [])];
  return (
    <Link
      ref={link}
      to={pathOf(entry)}
      className={classes.join(' ')}
      aria-label={entryLabel(entry)}
      aria-keyshortcuts={ENTRY_MOVE_KEYS}
      aria-describedby={moves.hint}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAGGED_ENTRY, key);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onKeyDown={(event) => {
        const days = ENTRY_MOVES[event.key];
        if (days === undefined || !event.altKey || event.ctrlKey || event.metaKey) {
          return;
        }
        event.preventDefault();
        moves.onMove(entry, days);
      }}
    >
      {withTime ? <span className="calendar-entry-time">{entry.time ?? 'All day'}</span> : null}
      {entry.done ? (
        <span className="calendar-entry-mark" aria-hidden="true">
          ✓
        </span>
      ) : null}
      <span className="calendar-entry-title">{entry.title}</span>
      <span className="calendar-entry-project">{entry.project.name}</span>
    </Link>
  );
}

/** The entries of each day, by day. */
function byDay(entries: readonly CalendarEntry[]): Map<string, CalendarEntry[]> {
  const days = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    days.set(entry.date, [...(days.get(entry.date) ?? []), entry]);
  }
  return days;
}

/** A day's accessible name: the day, whether it is today, and how many entries it has. */
function dayName(date: string, today: string, count: number): string {
  return [
    dayLabel(date),
    ...(date === today ? ['today'] : []),
    count === 0 ? 'nothing on the calendar' : `${String(count)} ${count === 1 ? 'entry' : 'entries'}`,
  ].join(', ');
}

/** What every view gets: the days' entries, today, the day that takes the keyboard, and what moves it. */
interface ViewProps {
  date: string;
  today: string;
  entries: Map<string, CalendarEntry[]>;
  /** The day reached by Tab: the others are reached by the arrow keys. */
  active: string;
  onDayKey: (event: KeyboardEvent, date: string) => void;
  onFocusDay: (date: string) => void;
  onOpenDay: (date: string) => void;
  onOpenEvent: OpenEvent;
  /** Starts a new event on a day, at a time or all day (UC-41 step 1); null without events here. */
  onNewEvent: ((date: string, time: string | null) => void) | null;
  /** Moving work items to another day (UC-42). */
  moves: EntryMoves;
}

/**
 * The month (FR-CA-01): its weeks from Monday, as a grid of days, today marked; a day with more than 3 entries shows 2
 * and "+N more", which opens the day.
 */
function MonthView({
  date,
  today,
  entries,
  active,
  onDayKey,
  onFocusDay,
  onOpenDay,
  onOpenEvent,
  onNewEvent,
  moves,
}: ViewProps) {
  const weeks = monthWeeks(date);
  const month = date.slice(0, 7);
  return (
    <table role="grid" className="calendar-month" aria-labelledby="calendar-period">
      <thead>
        <tr>
          {(weeks[0] ?? []).map((day) => (
            <th key={day} scope="col" abbr={dayLabel(day).split(',')[0]}>
              {weekdayName(day)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={week[0]}>
            {week.map((day) => {
              const listed = entries.get(day) ?? [];
              const shown = listed.length > MONTH_DAY_ENTRIES ? listed.slice(0, MONTH_DAY_ENTRIES - 1) : listed;
              const more = listed.length - shown.length;
              const classes = [
                'calendar-day',
                ...(day === today ? ['calendar-today'] : []),
                ...(day.slice(0, 7) === month ? [] : ['calendar-day-outside']),
              ];
              return (
                <td
                  key={day}
                  role="gridcell"
                  data-date={day}
                  className={classes.join(' ')}
                  tabIndex={day === active ? 0 : -1}
                  aria-label={dayName(day, today, listed.length)}
                  {...(day === today ? { 'aria-current': 'date' as const } : {})}
                  onKeyDown={(event) => {
                    onDayKey(event, day);
                  }}
                  onFocus={(event) => {
                    if (event.target === event.currentTarget) {
                      onFocusDay(day);
                    }
                  }}
                  onClick={(event) => {
                    // The day's empty space starts a new event on it, all day (UC-41 step 1); its entries open themselves.
                    if (!(event.target instanceof Element) || event.target.closest('a, button') === null) {
                      onNewEvent?.(day, null);
                    }
                  }}
                  {...dropTarget(day, moves)}
                >
                  <span className="calendar-day-number" aria-hidden="true">
                    {Number(day.slice(8))}
                  </span>
                  {shown.length === 0 ? null : (
                    <ul className="calendar-entries">
                      {shown.map((entry) => (
                        <li key={entryKey(entry)}>
                          <EntryLink entry={entry} withTime={false} onOpenEvent={onOpenEvent} moves={moves} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {more === 0 ? null : (
                    <button
                      type="button"
                      className="calendar-more"
                      aria-label={`${String(more)} more on ${dayLabel(day)}`}
                      onClick={() => {
                        onOpenDay(day);
                      }}
                    >
                      +{more} more
                    </button>
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Where an entry at `time` sits in the hours, in minutes after midnight: a work item for WORK_ITEM_MINUTES, an event to
 * its end, at least as long as a work item, so its line shows.
 */
function timedOf(entry: CalendarEntry, time: string): { start: number; end: number } {
  const start = minutesOf(time);
  const end = entry.kind !== 'work-item' && entry.until !== null ? minutesOf(entry.until) : start + WORK_ITEM_MINUTES;
  return { start, end: Math.max(end, start + WORK_ITEM_MINUTES / 2) };
}

/** The half hour of a day's hours at `clientY`: 09:00 where they have no height yet. */
function slotAt(hours: Element, clientY: number): string {
  const { top, height } = hours.getBoundingClientRect();
  if (height <= 0) {
    return '09:00';
  }
  const minutes = Math.min(1410, Math.max(0, Math.floor((((clientY - top) / height) * 1440) / 30) * 30));
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** The hours of the week and day views, for every reader but those of the screen: each entry says its time. */
function HourAxis() {
  return (
    <div className="calendar-axis" aria-hidden="true">
      <div className="calendar-axis-head" />
      <div className="calendar-axis-all-day">All day</div>
      <ol className="calendar-axis-hours">
        {Array.from({ length: 24 }, (_, hour) => (
          <li key={hour}>{`${String(hour).padStart(2, '0')}:00`}</li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The week or the day (FR-CA-01): a column per day, today marked, its name opening the day; above the hours, the all-day
 * row, where an entry without a time sits; then the hours, where an entry at a time sits at it, beside those whose
 * times overlap it.
 */
function TimeGridView({
  days,
  today,
  entries,
  active,
  onDayKey,
  onFocusDay,
  onOpenDay,
  onOpenEvent,
  onNewEvent,
  moves,
}: ViewProps & { days: string[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const allDayRows = Math.max(1, ...days.map((day) => (entries.get(day) ?? []).filter((e) => e.time === null).length));
  // The hours open at 07:00, where a day's entries usually start, under the days' names and the all-day row, which stay.
  useLayoutEffect(() => {
    const element = scroller.current;
    const hours = element?.querySelector<HTMLElement>('.calendar-hours');
    if (element !== null && hours !== null && hours !== undefined) {
      element.scrollTop = (hours.offsetHeight / 24) * 7;
    }
  }, []);
  return (
    <div
      ref={scroller}
      className="calendar-time-grid"
      style={{ '--calendar-days': days.length, '--calendar-all-day-rows': allDayRows } as CSSProperties}
    >
      <HourAxis />
      <div role="grid" className="calendar-columns" aria-labelledby="calendar-period">
        <div role="row" className="calendar-columns-row">
          {days.map((day) => {
            const listed = entries.get(day) ?? [];
            const allDay = listed.filter((entry) => entry.time === null);
            const timed = lanesOf(
              listed.flatMap((entry) => (entry.time === null ? [] : [{ entry, ...timedOf(entry, entry.time) }])),
            );
            return (
              <div
                key={day}
                role="gridcell"
                data-date={day}
                className={day === today ? 'calendar-column calendar-today' : 'calendar-column'}
                tabIndex={day === active ? 0 : -1}
                aria-label={dayName(day, today, listed.length)}
                {...(day === today ? { 'aria-current': 'date' as const } : {})}
                onKeyDown={(event) => {
                  onDayKey(event, day);
                }}
                onFocus={(event) => {
                  if (event.target === event.currentTarget) {
                    onFocusDay(day);
                  }
                }}
                {...dropTarget(day, moves)}
              >
                <button
                  type="button"
                  className="calendar-column-head"
                  tabIndex={-1}
                  aria-label={`Open ${dayLabel(day)}`}
                  onClick={() => {
                    onOpenDay(day);
                  }}
                >
                  <span>{weekdayName(day)}</span> <span className="calendar-day-number">{Number(day.slice(8))}</span>
                </button>
                <ul
                  className="calendar-all-day"
                  aria-label="All day"
                  onClick={(event) => {
                    if (event.target === event.currentTarget) {
                      onNewEvent?.(day, null);
                    }
                  }}
                >
                  {allDay.map((entry) => (
                    <li key={entryKey(entry)}>
                      <EntryLink entry={entry} withTime={false} onOpenEvent={onOpenEvent} moves={moves} />
                    </li>
                  ))}
                </ul>
                <ol
                  className="calendar-hours"
                  aria-label="By time"
                  onClick={(event) => {
                    // A time slot starts a new event at its half hour (UC-41 step 1).
                    if (event.target === event.currentTarget) {
                      onNewEvent?.(day, slotAt(event.currentTarget, event.clientY));
                    }
                  }}
                >
                  {timed.map(({ item, lane, lanes }) => (
                    <li
                      key={entryKey(item.entry)}
                      className="calendar-timed"
                      style={{
                        top: `${String((item.start / 1440) * 100)}%`,
                        height: `${String(((Math.min(item.end, 1440) - item.start) / 1440) * 100)}%`,
                        left: `${String((lane / lanes) * 100)}%`,
                        width: `${String(100 / lanes)}%`,
                      }}
                    >
                      <EntryLink entry={item.entry} withTime onOpenEvent={onOpenEvent} moves={moves} />
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * The agenda (FR-CA-01): the coming entries from its first day through the next 30 days, grouped by day, the days
 * without any left out, today marked.
 */
function AgendaView({
  days,
  today,
  entries,
  active,
  onDayKey,
  onFocusDay,
  onOpenEvent,
  moves,
}: ViewProps & { days: string[] }) {
  const listed = days.filter((day) => (entries.get(day) ?? []).length > 0);
  if (listed.length === 0) {
    return <p className="calendar-agenda-empty state-note">Nothing is on the calendar in these days.</p>;
  }
  return (
    <ol className="calendar-agenda" aria-labelledby="calendar-period">
      {listed.map((day) => {
        const items = entries.get(day) ?? [];
        return (
          <li
            key={day}
            data-date={day}
            className={day === today ? 'calendar-agenda-day calendar-today' : 'calendar-agenda-day'}
            tabIndex={day === active ? 0 : -1}
            aria-label={dayName(day, today, items.length)}
            {...(day === today ? { 'aria-current': 'date' as const } : {})}
            onKeyDown={(event) => {
              onDayKey(event, day);
            }}
            onFocus={(event) => {
              if (event.target === event.currentTarget) {
                onFocusDay(day);
              }
            }}
            {...dropTarget(day, moves)}
          >
            <h3>
              {dayLabel(day)}
              {day === today ? <span className="calendar-today-mark"> · Today</span> : null}
            </h3>
            <ul className="calendar-entries">
              {items.map((entry) => (
                <li key={entryKey(entry)}>
                  <EntryLink entry={entry} withTime onOpenEvent={onOpenEvent} moves={moves} />
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The day a key moves to from `date` in `view` (keyboard navigation between days): the arrow keys a day on either side,
 * or a week up and down, Home and End the week's first and last day; in the agenda, the listed day before or after, or
 * the first and last. Null for any other key.
 */
function dayMovedTo(key: string, view: CalendarView, date: string, listed: readonly string[]): string | null {
  if (view === 'agenda') {
    const at = listed.indexOf(date);
    const moves: Record<string, number> = {
      ArrowUp: at - 1,
      ArrowLeft: at - 1,
      ArrowDown: at + 1,
      ArrowRight: at + 1,
      Home: 0,
      End: listed.length - 1,
    };
    const to = moves[key];
    return to === undefined ? null : (listed[Math.max(0, Math.min(to, listed.length - 1))] ?? null);
  }
  const weekday = (new Date(`${date}T12:00:00.000Z`).getUTCDay() + 6) % 7;
  const moves: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -7,
    ArrowDown: 7,
    Home: -weekday,
    End: 6 - weekday,
  };
  const by = moves[key];
  return by === undefined ? null : shiftDate(date, by);
}

export interface CalendarScreenProps {
  store: StoreApi<CalendarState>;
  /** The view the address names (`?view=`). */
  view: CalendarView;
  /** The day the address names (`?date=`); null for today, which follows the device's calendar. */
  date: string | null;
  /** Shows another view or period, in the address, so reloading and going back keep it; a null date is today. */
  onNavigate: (view: CalendarView, date: string | null) => void;
  /** The event's dialog (UC-41): new events and opening one; absent without events here. */
  eventForm?: StoreApi<EventFormState>;
  /** The subscribed calendars (UC-43): their list, the form that adds one, and Refresh; absent without any here. */
  subscriptions?: StoreApi<SubscriptionsState>;
}

/**
 * The calendar (UC-40, FR-CA-01): month, week, day and agenda views of what is on each day, with the previous, next and
 * today controls; the view and period are in the address. Each entry is of a kind, in its kind's color and said in its
 * accessible name: the work items with a due date on that date (FR-CA-06), opening in their dialog on their board
 * (AF-02); Mosaic's events, each occurrence of a repeating one on its day (UC-41, FR-CA-05), opening in their dialog,
 * which "New event", a day's empty space or a time slot also opens for a new one (UC-41 step 1). The subscribed
 * calendars' events (UC-43, FR-CA-09) are a kind of entry beside them, in every view, each in its calendar's color and
 * named with its calendar, opening read-only (FR-CA-10); "Subscribed calendars" lists them, subscribes to another and
 * refreshes them, and a calendar that could not be refreshed is said over the grid, its events marked (AF-05).
 *
 * A work item moves to another day (UC-42, FR-CA-07): dragged onto any part of a day, its time slots and all-day row
 * included, or moved a day by Alt and the left and right arrow keys, a week by Alt and up and down, keeping the focus;
 * its due time stays, and the calendar says where it went. Only work items move: events do not (AF-01).
 *
 * The days are a grid (a list in the agenda) that the arrow keys move through, Home and End to the week's ends, Page Up
 * and Page Down to the period before and after, and Enter opens the day. The entries are read when the days are shown,
 * after each sync, and today follows the device's calendar as the dashboard does (UC-38 AF-03).
 */
export function CalendarScreen({ store, view, date, onNavigate, eventForm, subscriptions }: CalendarScreenProps) {
  const available = useStore(store, (state) => state.available);
  const today = useStore(store, (state) => state.today);
  const entries = useStore(store, (state) => state.entries);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const show = useStore(store, (state) => state.show);
  const checkDay = useStore(store, (state) => state.checkDay);
  const watchDay = useStore(store, (state) => state.watchDay);
  const reschedule = useStore(store, (state) => state.reschedule);
  const moved = useStore(store, (state) => state.moved);
  const moveProblem = useStore(store, (state) => state.moveProblem);
  const moveHint = useId();
  const subscribedList = useStore(subscriptions ?? NO_SUBSCRIPTIONS, (state) => state.subscriptions);
  const [openSubscribed, setOpenSubscribed] = useState<CalendarSubscribedEntry | null>(null);
  const [managing, setManaging] = useState(false);
  /** The work item moved by keyboard, which takes the focus once drawn on its new day (UC-42). */
  const [movedFocus, setMovedFocus] = useState<string | null>(null);
  const clearMovedFocus = useCallback(() => {
    setMovedFocus(null);
  }, []);
  const shown = date ?? today;
  const { from, to } = periodOf(view, shown);
  const [focused, setFocused] = useState<string | null>(null);
  /** The day the keyboard moved to, which takes the focus once drawn. */
  const moving = useRef<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void show(from, to);
  }, [show, from, to]);

  useEffect(() => {
    void subscriptions?.getState().load();
  }, [subscriptions]);

  useEffect(() => {
    checkDay();
    const stop = watchDay();
    const check = () => {
      if (document.visibilityState === 'visible') {
        checkDay();
      }
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [checkDay, watchDay]);

  const days = daysBetweenInclusive(from, to);
  const dayEntries = byDay((entries ?? []).filter((entry) => from <= entry.date && entry.date <= to));
  const listed = view === 'agenda' ? days.filter((day) => (dayEntries.get(day) ?? []).length > 0) : days;
  const reachable = (day: string | null) => day !== null && listed.includes(day);
  const active = [focused, shown, today].find(reachable) ?? listed[0] ?? shown;

  // A day reached by the keyboard takes the focus once its period is drawn, this one or the one it moved to; when it is
  // not listed there (an agenda's day without entries), the day Tab reaches does.
  useEffect(() => {
    const target = moving.current;
    if (target === null || !days.includes(target)) {
      return;
    }
    moving.current = null;
    const cell =
      body.current?.querySelector<HTMLElement>(`[data-date="${target}"]`) ??
      body.current?.querySelector<HTMLElement>('[data-date][tabindex="0"]');
    cell?.focus();
  });

  const go = (step: 1 | -1) => {
    onNavigate(view, stepPeriod(view, shown, step));
  };
  const onDayKey = (event: KeyboardEvent, day: string) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      const moved = stepPeriod(view, shown, event.key === 'PageUp' ? -1 : 1);
      moving.current = moved;
      setFocused(moved);
      onNavigate(view, moved);
      return;
    }
    if (event.key === 'Enter' && view !== 'day' && view !== 'agenda') {
      event.preventDefault();
      onNavigate('day', day);
      return;
    }
    const to_ = dayMovedTo(event.key, view, day, listed);
    if (to_ === null) {
      return;
    }
    event.preventDefault();
    moving.current = to_;
    setFocused(to_);
    if (!days.includes(to_)) {
      onNavigate(view, to_);
    }
  };

  if (!available) {
    return (
      <section aria-labelledby="calendar-heading" className="calendar">
        <h1 id="calendar-heading">Calendar</h1>
        <p>The calendar needs a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }

  const events = eventForm?.getState().available === true ? eventForm : null;
  const moves: EntryMoves = {
    hint: moveHint,
    // By keyboard, the work item keeps the focus, on its new day, in the period that shows it.
    onMove: (entry, by) => {
      const target = shiftDate(entry.date, by);
      void reschedule(entry, target).then((done) => {
        if (!done) {
          return;
        }
        setMovedFocus(entryKey(entry));
        if (!days.includes(target)) {
          onNavigate(view, target);
        }
      });
    },
    onDrop: (key, day) => {
      const entry = (entries ?? []).find((each) => entryKey(each) === key);
      if (entry !== undefined && entry.date !== day) {
        void reschedule(entry, day);
      }
    },
    focus: movedFocus,
    onFocused: clearMovedFocus,
  };
  const viewProps: ViewProps = {
    date: shown,
    today,
    entries: dayEntries,
    active,
    onDayKey,
    onFocusDay: setFocused,
    onOpenDay: (day) => {
      onNavigate('day', day);
    },
    onOpenEvent:
      events === null && subscriptions === undefined
        ? null
        : (entry) => {
            if (entry.kind === 'subscribed-event') {
              setOpenSubscribed(entry);
            } else {
              void events?.getState().openEvent(entry.id, entry.occurrence);
            }
          },
    onNewEvent:
      events === null
        ? null
        : (day, time) => {
            events.getState().startNew({ date: day, time });
          },
    moves,
  };
  let content: ReactNode;
  if (view === 'month') {
    content = <MonthView {...viewProps} />;
  } else if (view === 'agenda') {
    content = <AgendaView {...viewProps} days={days} />;
  } else {
    content = <TimeGridView key={view} {...viewProps} days={days} />;
  }
  return (
    <section aria-labelledby="calendar-heading" className="calendar">
      <h1 id="calendar-heading">Calendar</h1>
      <div className="calendar-toolbar">
        <div role="group" aria-label="Period" className="calendar-steps">
          <button
            type="button"
            aria-label={`Previous ${STEP_NAMES[view]}`}
            onClick={() => {
              go(-1);
            }}
          >
            ‹
          </button>
          <button
            type="button"
            aria-pressed={date === null}
            onClick={() => {
              setFocused(null);
              onNavigate(view, null);
            }}
          >
            Today
          </button>
          <button
            type="button"
            aria-label={`Next ${STEP_NAMES[view]}`}
            onClick={() => {
              go(1);
            }}
          >
            ›
          </button>
        </div>
        <h2 id="calendar-period" aria-live="polite">
          {periodTitle(view, shown)}
        </h2>
        {subscriptions === undefined ? null : (
          <button
            type="button"
            className="calendar-subscriptions-open button-quiet"
            aria-haspopup="dialog"
            onClick={() => {
              setManaging(true);
            }}
          >
            Subscribed calendars
          </button>
        )}
        {events === null ? null : (
          <button
            type="button"
            className="calendar-new-event button-primary"
            onClick={() => {
              events.getState().startNew({ date: active, time: '09:00' });
            }}
          >
            New event
          </button>
        )}
        <div role="group" aria-label="View" className="calendar-views">
          {CALENDAR_VIEWS.map((each) => (
            <button
              key={each}
              type="button"
              aria-pressed={each === view}
              onClick={() => {
                onNavigate(each, date);
              }}
            >
              {VIEW_NAMES[each]}
            </button>
          ))}
        </div>
      </div>
      {loadProblem === null ? null : (
        <p role="alert">
          {loadProblem.kind === 'locked'
            ? "The vault's keys are not on this device: unlock the vault to see the calendar."
            : 'The calendar cannot be read right now. Try again.'}
        </p>
      )}
      {entries === null && loadProblem === null ? (
        <p role="status" className="state-note">
          Reading the calendar…
        </p>
      ) : null}
      {moveProblem === null ? null : <p role="alert">{moveProblem}</p>}
      {(subscribedList ?? [])
        .filter((each) => each.outOfDate)
        .map((each) => (
          <p key={each.id} role="status" className="calendar-out-of-date">
            {each.refreshedAt === null
              ? `“${each.name}” could not be fetched: its events are not on this device yet.`
              : `“${each.name}” could not be refreshed: its events may be out of date. Last refreshed ${refreshedAtLabel(each.refreshedAt)}.`}
          </p>
        ))}
      {moved === null ? null : (
        <p role="status" className="calendar-moved">
          {`Moved “${moved.title}” to ${dayLabel(moved.date)}.`}
        </p>
      )}
      <p id={moveHint} className="visually-hidden">
        Alt and the arrow keys move a focused task to another day: left and right a day, up and down a week.
      </p>
      <div ref={body} className={`calendar-body calendar-body-${view}`}>
        {content}
      </div>
      {events === null ? null : <EventDialog store={events} />}
      {openSubscribed === null ? null : (
        <SubscribedEventDialog
          entry={openSubscribed}
          onClose={() => {
            setOpenSubscribed(null);
          }}
        />
      )}
      {subscriptions === undefined || !managing ? null : (
        <SubscriptionsDialog
          store={subscriptions}
          onClose={() => {
            setManaging(false);
          }}
        />
      )}
    </section>
  );
}
