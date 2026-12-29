import {
  focusRange,
  formatFocusTime,
  isFocusPreset,
  isMosaicError,
  stepFocusPeriod,
  type FocusHistory,
  type FocusPeriod,
  type FocusPreset,
  type FocusWorkItem,
} from '@mosaic/core';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { dayLabel } from '../calendar/periods';
import { focusPeriodTitle, periodOfSelection, type FocusSelection } from '../pomodoro/focus-periods';
import type { FocusHistoryState } from '../stores/focus-history-store';

export interface FocusHistoryScreenProps {
  store: StoreApi<FocusHistoryState>;
  /** The period the address names (`?period=`): this week when it names none. */
  selection: FocusSelection;
  /** Shows another period, in the address, so reloading and going back keep it. */
  onNavigate: (selection: FocusSelection) => void;
}

const PRESETS: readonly { kind: FocusPreset; label: string }[] = [
  { kind: 'day', label: 'Today' },
  { kind: 'week', label: 'This week' },
  { kind: 'month', label: 'This month' },
];

const PROBLEMS = {
  locked: "The vault's keys are not on this device: unlock the vault to see the focus history.",
  unavailable: 'The focus history cannot be read right now. Try again.',
};

/** How many sessions, "1 session" or "5 sessions". */
const sessionsOf = (count: number) => `${String(count)} session${count === 1 ? '' : 's'}`;

const samePeriod = (a: FocusPeriod, b: FocusPeriod) => a.kind === b.kind && a.from === b.from && a.to === b.to;

/** What a work item's row is named: its title, marked when in the Trash, or what stands for it (AF-02). */
function workItemName(workItem: FocusWorkItem): string {
  if (workItem.kind === 'task') {
    return workItem.trashed ? `${workItem.title} (in the Trash)` : workItem.title;
  }
  return workItem.kind === 'deleted' ? 'Deleted work item' : 'No work item';
}

/**
 * A table of sums: its caption, what its first column holds, and a row per sum, each its names then its time. On a phone
 * each row is drawn as a card, which takes the elements' own roles away: each names its role, and each cell its column.
 */
function SumTable({
  caption,
  heads,
  rows,
}: {
  caption: string;
  heads: string[];
  rows: { key: string; names: string[]; focusMs: number; sessions: number }[];
}) {
  return (
    <table role="table" className="focus-history-table">
      <caption>{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {heads.map((head) => (
            <th key={head} role="columnheader" scope="col">
              {head}
            </th>
          ))}
          <th role="columnheader" scope="col">
            Focus time
          </th>
          <th role="columnheader" scope="col">
            Sessions
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(({ key, names, focusMs, sessions }) => (
          <tr key={key} role="row">
            {names.map((name, index) =>
              index === 0 ? (
                <th key={index} role="rowheader" scope="row" data-label={heads[index]}>
                  {name}
                </th>
              ) : (
                <td key={index} role="cell" data-label={heads[index]}>
                  {name}
                </td>
              ),
            )}
            <td role="cell" data-label="Focus time">
              {formatFocusTime(focusMs)}
            </td>
            <td role="cell" data-label="Sessions">
              {sessions}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The sums of the period (step 2): the total, then per day, per project and per work item. */
function Sums({ history }: { history: FocusHistory }) {
  if (history.total.sessions === 0) {
    return <p className="state-note">No completed focus sessions in this period.</p>;
  }
  return (
    <>
      <p className="focus-history-total">
        {formatFocusTime(history.total.focusMs)} of focus in {sessionsOf(history.total.sessions)}
      </p>
      <SumTable
        caption="By day"
        heads={['Day']}
        rows={history.days.map(({ date, focusMs, sessions }) => ({
          key: date,
          names: [dayLabel(date)],
          focusMs,
          sessions,
        }))}
      />
      <SumTable
        caption="By project"
        heads={['Project']}
        rows={history.projects.map(({ project, focusMs, sessions }) => ({
          key: project?.id ?? 'none',
          names: [project?.name ?? 'No project'],
          focusMs,
          sessions,
        }))}
      />
      <SumTable
        caption="By work item"
        heads={['Work item', 'Project']}
        rows={history.workItems.map(({ workItem, focusMs, sessions }) => ({
          key: workItem.kind === 'task' ? workItem.id : workItem.kind,
          names: [workItemName(workItem), (workItem.kind === 'task' ? workItem.project?.name : null) ?? 'No project'],
          focusMs,
          sessions,
        }))}
      />
    </>
  );
}

/** Two days to show the focus of (step 1): the period shown's until changed. */
function RangeForm({ period, onShow }: { period: FocusPeriod; onShow: (selection: FocusSelection) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = data.get(name);
      return typeof value === 'string' ? value : '';
    };
    const from = text('from');
    const to = text('to');
    try {
      focusRange(from, to);
    } catch (error) {
      setProblem(isMosaicError(error) ? error.message : PROBLEMS.unavailable);
      return;
    }
    setProblem(null);
    onShow({ kind: 'range', from, to });
  };
  return (
    <form aria-label="Range of days" className="focus-history-range" onSubmit={submit}>
      <label>
        From
        <input type="date" name="from" defaultValue={period.from} />
      </label>
      <label>
        To
        <input type="date" name="to" defaultValue={period.to} />
      </label>
      <button type="submit">Show</button>
      {problem === null ? null : <p role="alert">{problem}</p>}
    </form>
  );
}

/**
 * The focus history (UC-48, FR-PO-10), from the Pomodoro view: the period in the address, this week until another is
 * picked (the owner's decision of 2026-12-10); Today, This week and This month, each stepping to the one before or after,
 * and a range of two days (step 1). The completed focus sessions of the period, summed with their total, per day, per
 * project and per work item, in tables (step 2); a period without any says so (AF-01); a work item in the Trash is marked
 * so, and one deleted for good shows as "Deleted work item" (AF-02). Today follows the device's calendar, as the
 * dashboard does, and the sums are read again after each sync.
 */
export function FocusHistoryScreen({ store, selection, onNavigate }: FocusHistoryScreenProps) {
  const available = useStore(store, (state) => state.available);
  const today = useStore(store, (state) => state.today);
  const history = useStore(store, (state) => state.history);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const show = useStore(store, (state) => state.show);
  const checkDay = useStore(store, (state) => state.checkDay);
  const period = periodOfSelection(selection, today);
  const { kind, from, to } = period;

  useEffect(() => {
    void show({ kind, from, to });
  }, [show, kind, from, to]);

  useEffect(() => {
    checkDay();
    const check = () => {
      if (document.visibilityState === 'visible') {
        checkDay();
      }
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [checkDay]);

  if (!available) {
    return (
      <section aria-labelledby="focus-history-heading" className="focus-history">
        <h1 id="focus-history-heading">Focus history</h1>
        <p className="state-note">The focus history needs the vault: sign in and unlock it first.</p>
      </section>
    );
  }
  const step = (by: 1 | -1) => {
    if (isFocusPreset(period)) {
      onNavigate({ kind: period.kind, date: stepFocusPeriod(period, by).from });
    }
  };
  const shown = history !== null && samePeriod(history.period, period) ? history : null;
  return (
    <section aria-labelledby="focus-history-heading" className="focus-history">
      <h1 id="focus-history-heading">Focus history</h1>
      <div className="calendar-toolbar">
        <div role="group" aria-label="Period" className="calendar-steps">
          {isFocusPreset(period) ? (
            <button
              type="button"
              aria-label={`Previous ${period.kind}`}
              onClick={() => {
                step(-1);
              }}
            >
              ‹
            </button>
          ) : null}
          {PRESETS.map((preset) => (
            <button
              key={preset.kind}
              type="button"
              aria-pressed={selection.kind === preset.kind && 'date' in selection && selection.date === null}
              onClick={() => {
                onNavigate({ kind: preset.kind, date: null });
              }}
            >
              {preset.label}
            </button>
          ))}
          {isFocusPreset(period) ? (
            <button
              type="button"
              aria-label={`Next ${period.kind}`}
              onClick={() => {
                step(1);
              }}
            >
              ›
            </button>
          ) : null}
        </div>
        <h2 id="focus-history-period" aria-live="polite">
          {focusPeriodTitle(period)}
        </h2>
      </div>
      <RangeForm key={`${from}/${to}`} period={period} onShow={onNavigate} />
      {loadProblem !== null ? (
        <p role="alert">{PROBLEMS[loadProblem]}</p>
      ) : shown === null ? null : (
        <Sums history={shown} />
      )}
    </section>
  );
}
