import {
  CALENDAR_COLORS,
  type CalendarColor,
  type CalendarSubscribedEntry,
  type CalendarSubscription,
} from '@mosaic/core';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { dayLabel } from '../calendar/periods';
import type { SubscriptionsState } from '../stores/subscriptions-store';
import { Field } from './Field';

/** Each color of the palette in words: the swatch says it, never alone. */
export const COLOR_NAMES: Record<CalendarColor, string> = {
  blue: 'Blue',
  green: 'Green',
  gold: 'Gold',
  orange: 'Orange',
  red: 'Red',
  pink: 'Pink',
  brown: 'Brown',
  indigo: 'Indigo',
};

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** When a calendar was last refreshed, in the device's words. */
export function refreshedAtLabel(at: Date): string {
  return WHEN.format(at);
}

/** What the web version says before subscribing (FR-CA-12): the server sees the calendar on its way. */
export const THROUGH_SERVER_NOTICE =
  'On the web, Mosaic fetches the calendar through your Mosaic server: the server sees its address and its events while it passes them on, and keeps neither. The installed apps fetch it directly.';

/** What the web version without a server says (AF-06): nothing can fetch the calendar. */
export const NO_SERVER_NOTICE =
  'Subscribed calendars cannot be shown on the web without a Mosaic server: the installed apps and the CLI fetch them directly.';

/** Closes a dialog on Escape. */
function onEscape(close: () => void) {
  return (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
}

/** How a subscription stands on this device: refreshed, possibly out of date (AF-05), or not fetched here yet. */
function stateOf(subscription: { refreshedAt: Date | null; outOfDate: boolean }): string {
  if (subscription.refreshedAt === null) {
    return subscription.outOfDate ? 'Could not be fetched on this device yet' : 'Not fetched on this device yet';
  }
  const at = refreshedAtLabel(subscription.refreshedAt);
  return subscription.outOfDate ? `Possibly out of date: last refreshed ${at}` : `Refreshed ${at}`;
}

/** What the confirmation of a removal says (UC-44): a removed subscription is deleted at once, never kept in the Trash. */
export const REMOVE_NOTICE =
  'Its events leave the calendar on every device. It is not kept in the Trash, and cannot be restored: subscribe again to get it back.';

/**
 * Asks whether to remove `subscription` (UC-44 step 1), naming it; Cancel, or Escape, answers no and changes nothing
 * (AF-01), and has the focus first, as removing cannot be undone.
 */
function RemoveQuestion({
  subscription,
  onConfirm,
  onCancel,
}: {
  subscription: CalendarSubscription;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="shell-dialog calendar-subscription-question"
      onKeyDown={onEscape(onCancel)}
    >
      <h3 id={`${id}-title`}>{`Remove the subscribed calendar “${subscription.name}”?`}</h3>
      <p id={`${id}-description`}>{REMOVE_NOTICE}</p>
      <div className="shell-dialog-actions">
        <button ref={cancel} type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button-danger" onClick={onConfirm}>
          Remove the calendar
        </button>
      </div>
    </div>
  );
}

/**
 * The subscribed calendars (UC-43): each with its color and when this device last refreshed it, Refresh, which fetches
 * them all again (step 5), and the form that subscribes to another (steps 1 to 4): its name, its address and its color,
 * the first unused preselected. The web version says first that its server sees the calendar on its way (FR-CA-12), and
 * without a server that it cannot fetch any (AF-06). Each is removed with its Remove, once the question naming it is
 * answered (UC-44); its events leave the calendar at once.
 */
export function SubscriptionsDialog({ store, onClose }: { store: StoreApi<SubscriptionsState>; onClose: () => void }) {
  const subscriptions = useStore(store, (state) => state.subscriptions);
  const nextColor = useStore(store, (state) => state.nextColor);
  const feeds = useStore(store, (state) => state.feeds);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const saving = useStore(store, (state) => state.saving);
  const formProblem = useStore(store, (state) => state.formProblem);
  const added = useStore(store, (state) => state.added);
  const refreshing = useStore(store, (state) => state.refreshing);
  const refreshResult = useStore(store, (state) => state.refreshResult);
  const removing = useStore(store, (state) => state.removing);
  const removed = useStore(store, (state) => state.removed);
  const removeProblem = useStore(store, (state) => state.removeProblem);
  const [confirming, setConfirming] = useState<CalendarSubscription | null>(null);
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [color, setColor] = useState<CalendarColor | null>(null);
  const colorId = useId();
  const noticeId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
    void store.getState().load();
  }, [store]);

  const cannot = feeds === 'none';
  const chosen = color ?? nextColor;
  const errorOf = (field: 'name' | 'address' | 'color') =>
    formProblem?.field === field ? formProblem.message : undefined;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${noticeId}-heading`}
      className="shell-dialog calendar-subscriptions"
      onKeyDown={onEscape(onClose)}
    >
      <h2 id={`${noticeId}-heading`} ref={heading} tabIndex={-1}>
        Subscribed calendars
      </h2>
      {loadProblem === null ? null : <p role="alert">{loadProblem}</p>}
      {subscriptions === null || subscriptions.length === 0 ? (
        subscriptions === null ? null : (
          <p className="state-note">No calendar is subscribed yet.</p>
        )
      ) : (
        <ul aria-label="Subscribed calendars" className="calendar-subscription-list">
          {subscriptions.map((each) => (
            <li key={each.id}>
              <span
                aria-hidden="true"
                className="calendar-swatch"
                style={{ background: `var(--calendar-color-${each.color})` }}
              />
              <span className="calendar-subscription-name">{each.name}</span>
              <span className="calendar-subscription-color">{COLOR_NAMES[each.color]}</span>
              <span className={each.outOfDate ? 'calendar-subscription-stale' : 'calendar-subscription-state'}>
                {stateOf(each)}
              </span>
              <button
                ref={(button) => {
                  if (button === null) {
                    removeButtons.current.delete(each.id);
                  } else {
                    removeButtons.current.set(each.id, button);
                  }
                }}
                type="button"
                className="calendar-subscription-remove button-quiet"
                aria-label={`Remove “${each.name}”`}
                disabled={removing !== null}
                onClick={() => {
                  setConfirming(each);
                }}
              >
                {removing === each.id ? 'Removing…' : 'Remove'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {subscriptions === null || subscriptions.length === 0 ? null : (
        <div className="shell-dialog-actions">
          <button
            type="button"
            disabled={refreshing || cannot}
            onClick={() => {
              void store.getState().refresh();
            }}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      )}
      {refreshResult === null ? null : <p role="status">{refreshResult}</p>}
      {removed === null ? null : <p role="status">{`Removed “${removed}” and its events.`}</p>}
      {removeProblem === null ? null : <p role="alert">{removeProblem}</p>}
      {confirming === null ? null : (
        <RemoveQuestion
          subscription={confirming}
          onConfirm={() => {
            setConfirming(null);
            heading.current?.focus();
            void store.getState().remove(confirming.id);
          }}
          onCancel={() => {
            setConfirming(null);
            removeButtons.current.get(confirming.id)?.focus();
          }}
        />
      )}
      <form
        aria-labelledby={`${noticeId}-form`}
        aria-describedby={cannot || feeds === 'server' ? noticeId : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void store
            .getState()
            .subscribe({ name, address, color: chosen })
            .then((done) => {
              if (done) {
                setName('');
                setAddress('');
                setColor(null);
              }
            });
        }}
      >
        <h3 id={`${noticeId}-form`}>Subscribe to a calendar</h3>
        {feeds === 'server' ? (
          <p id={noticeId} className="calendar-subscriptions-notice">
            {THROUGH_SERVER_NOTICE}
          </p>
        ) : null}
        {cannot ? (
          <p id={noticeId} role="note" className="calendar-subscriptions-notice">
            {NO_SERVER_NOTICE}
          </p>
        ) : null}
        <fieldset disabled={cannot || saving}>
          <Field label="Name" type="text" autoComplete="off" value={name} error={errorOf('name')} onChange={setName} />
          <Field
            label="Address (https://…)"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={address}
            error={errorOf('address')}
            onChange={setAddress}
          />
          <div className="field">
            <label htmlFor={colorId}>Color</label>
            <select
              id={colorId}
              value={chosen}
              aria-invalid={errorOf('color') === undefined ? undefined : true}
              onChange={(event) => {
                setColor(event.target.value as CalendarColor);
              }}
            >
              {CALENDAR_COLORS.map((each) => (
                <option key={each} value={each}>
                  {COLOR_NAMES[each]}
                </option>
              ))}
            </select>
            {errorOf('color') === undefined ? null : <p className="field-error">{errorOf('color')}</p>}
          </div>
        </fieldset>
        {formProblem?.field === 'form' ? <p role="alert">{formProblem.message}</p> : null}
        {formProblem !== null && formProblem.field !== 'form' ? (
          <p role="alert" className="visually-hidden">
            {formProblem.message}
          </p>
        ) : null}
        {added === null ? null : <p role="status">{`Subscribed to “${added}”.`}</p>}
        <div className="shell-dialog-actions">
          <button type="submit" disabled={cannot || saving}>
            {saving ? 'Subscribing…' : 'Subscribe'}
          </button>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </form>
    </div>
  );
}

/** A subscribed event's times on its day: from its start to its end, or all day, the days an all-day one takes. */
function whenOf(entry: CalendarSubscribedEntry): string {
  const { when, lastDate } = entry.event;
  if (when.allDay) {
    return lastDate === null || lastDate === when.date
      ? `${dayLabel(when.date)}, all day`
      : `${dayLabel(when.date)} to ${dayLabel(lastDate)}, all day`;
  }
  return `${dayLabel(entry.date)}, ${entry.time ?? ''} to ${entry.until === '24:00' ? 'the next day' : (entry.until ?? '')}`;
}

/**
 * A subscribed calendar's event, read-only (UC-43, FR-CA-10): its title, times, place and description, as plain text,
 * never as markup, and the calendar it comes from; nothing edits, deletes or moves it.
 */
export function SubscribedEventDialog({ entry, onClose }: { entry: CalendarSubscribedEntry; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  useEffect(() => {
    close.current?.focus();
  }, []);
  const { subscription } = entry;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      className="shell-dialog subscribed-event-dialog"
      onKeyDown={onEscape(onClose)}
    >
      <h2 id={headingId}>{entry.title}</h2>
      <dl>
        <dt>When</dt>
        <dd>{whenOf(entry)}</dd>
        {entry.place === null ? null : (
          <>
            <dt>Where</dt>
            <dd>{entry.place}</dd>
          </>
        )}
        {entry.description === null ? null : (
          <>
            <dt>Description</dt>
            <dd className="subscribed-event-description">{entry.description}</dd>
          </>
        )}
        <dt>Calendar</dt>
        <dd>
          <span
            aria-hidden="true"
            className="calendar-swatch"
            style={{ background: `var(--calendar-color-${subscription.color})` }}
          />
          {subscription.name}
        </dd>
      </dl>
      <p className="subscribed-event-read-only">
        {`This event comes from the subscribed calendar “${subscription.name}”: it is read-only in Mosaic.`}
      </p>
      {subscription.outOfDate ? (
        <p role="note">
          {subscription.refreshedAt === null
            ? 'Its calendar could not be refreshed: it may be out of date.'
            : `Its calendar could not be refreshed: it may be out of date. Last refreshed ${refreshedAtLabel(subscription.refreshedAt)}.`}
        </p>
      ) : null}
      <div className="shell-dialog-actions">
        <button ref={close} type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
