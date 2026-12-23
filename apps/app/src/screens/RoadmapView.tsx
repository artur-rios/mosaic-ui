import {
  shiftDate,
  type ArrangedView,
  type Project,
  type ProjectView,
  type RoadmapZoom,
  type Task,
} from '@mosaic/core';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type UIEvent,
} from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import {
  DAY_WIDTH,
  dayAt,
  dayText,
  draggedDates,
  firstShownDay,
  itemLabel,
  milestoneLabel,
  placementOf,
  roadmapGroups,
  shapeOf,
  timelineRange,
  titleOf,
  unitsOf,
  xOf,
  ZOOM_NAMES,
  zoomIn,
  zoomOut,
  type DragPart,
  type ItemDates,
  type RoadmapMilestone,
} from '../roadmap/timeline';
import type { BoardState } from '../stores/board-store';

// A roadmap view (UC-68, FR-VW-07): its work items on a timeline of days (roadmap/timeline.ts), under an issue project's
// milestones' markers, the undated listed beside. Dragged with the pointer, through pointer events (pointerdown, move
// and up, the pointer captured): a bar moved or one of its ends, a point moved or given a start by its handle, a marker
// moving its milestone; an undated item dropped on a day of the timeline. A drag shorter than a few pixels is a click;
// Escape or a cancelled pointer gives it up, nothing saved. The same by keyboard: the timeline is a grid with one tab
// stop, the up and down arrows going from row to row, left and right moving the item focused by a day (a week with
// Shift), only its start with Alt, only its due date with Alt and Shift; Enter opens it, and Enter on an undated item
// places it from today. Each change is saved as the work item's own edit, or the milestone's, and said; a refusal is
// said and the item goes back to its dates. Zoomed in weeks, months or quarters by buttons, + and -, or Ctrl and the
// wheel (AF-02); the zoom and the first day shown are kept on the device for the view.

/** How far a pointer moves before a press is a drag, in pixels. */
const THRESHOLD = 4;

/** How long the roadmap waits after a scroll ends before keeping where it was left, in milliseconds. */
const KEEP_DELAY = 250;

/** What a cell of the timeline holds: a work item, or a milestone's marker. */
type Target = { kind: 'item'; id: string } | { kind: 'milestone'; id: string };

const keyOf = (target: Target) => `${target.kind}:${target.id}`;

function targetOf(key: string): Target | null {
  const at = key.indexOf(':');
  const kind = key.slice(0, at);
  const id = key.slice(at + 1);
  return kind === 'item' || kind === 'milestone' ? { kind, id } : null;
}

/** A drag under way: the pointer's, where it was pressed, whether it moved enough to be a drag, and what it drags. */
interface Drag {
  pointerId: number;
  x: number;
  y: number;
  moved: boolean;
  target: Target | { kind: 'undated'; id: string };
  part: DragPart;
}

/** What a drag shows before it is let go. */
type Preview =
  | { kind: 'item'; id: string; dates: ItemDates }
  | { kind: 'milestone'; id: string; dueDate: string }
  | { kind: 'undated'; id: string; title: string; day: string | null; x: number; y: number };

/** A row of the timeline: a group's heading, with its milestone's marker when it has a due date, or a work item. */
type Row =
  | { kind: 'heading'; key: string; name: string; milestone: RoadmapMilestone | null }
  | { kind: 'item'; key: string; task: Task };

export function RoadmapView({
  store,
  view,
  arranged,
  project,
  today,
  onOpenTask,
}: {
  store: StoreApi<BoardState>;
  view: ProjectView;
  arranged: ArrangedView<Task>;
  project: Project;
  /** Today on the device's calendar, where an undated item is placed by keyboard and the today line is drawn. */
  today: string;
  onOpenTask?: (task: Task) => void;
}) {
  const milestoneOptions = useStore(store, (state) => state.milestoneOptions);
  const place = useStore(store, (state) => state.roadmapPlace);
  const problem = useStore(store, (state) => state.roadmapProblem);
  const [zoom, setZoom] = useState<RoadmapZoom>(place?.zoom ?? 'months');
  const zoomRef = useRef(zoom);
  // The first day shown, at the timeline's left, followed as it scrolls: where it was left on the device, or the unit
  // before today's. The timeline holds the day it was opened, zoomed or sent to today at, whatever its work items' dates.
  const anchor = useRef(place?.from ?? firstShownDay(zoom, today));
  const [shownFrom, setShownFrom] = useState(() => place?.from ?? firstShownDay(place?.zoom ?? 'months', today));
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ItemDates>>(new Map());
  const [milestoneDrafts, setMilestoneDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const pending = useRef(new Map<string, number>());
  const [said, setSaid] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const drag = useRef<Drag | null>(null);
  // Escape gives a drag up, nothing saved: listened to on the window while a drag is under way, wherever the focus is.
  const onEscape = useMemo(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && drag.current !== null) {
        event.preventDefault();
        drag.current = null;
        setPreview(null);
        window.removeEventListener('keydown', listener, true);
      }
    };
    return listener;
  }, []);
  const clickDragged = useRef(false);
  const [active, setActive] = useState<string | null>(null);
  const focusAfter = useRef<string | null>(null);
  // Where the roadmap is kept once its scrolling ends, and when; kept at once when it goes meanwhile.
  const keeping = useRef<{ timer: ReturnType<typeof setTimeout>; at: { zoom: RoadmapZoom; from: string } } | null>(
    null,
  );
  const scroller = useRef<HTMLDivElement>(null);
  const axis = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const id = useId();
  const hintId = `${id}-hint`;
  const undatedHintId = `${id}-undated`;

  // The work items as last changed here, before the board read again shows it; an undated one placed shows dated at once.
  const withDraft = (task: Task): Task => {
    const draft = drafts.get(task.id);
    return draft === undefined ? task : { ...task, ...draft };
  };
  const undatedAll = arranged.undated ?? [];
  const dated = [
    ...arranged.groups.flatMap((group) => group.tasks),
    ...undatedAll.filter((task) => drafts.has(task.id)),
  ].map(withDraft);
  const undated = undatedAll.filter((task) => !drafts.has(task.id));
  const milestones = milestoneOptions.map((milestone) => {
    const draft = milestoneDrafts.get(milestone.id);
    return draft === undefined ? milestone : { ...milestone, dueDate: draft };
  });
  const groups = roadmapGroups(dated, project.kind, milestones, view.filters);
  const rows: Row[] = groups.flatMap((group) => [
    ...(group.name === null
      ? []
      : [{ kind: 'heading' as const, key: `group:${group.key}`, name: group.name, milestone: group.milestone }]),
    ...group.tasks.map((task) => ({ kind: 'item' as const, key: keyOf({ kind: 'item', id: task.id }), task })),
  ]);
  const focusables = rows.flatMap((row) =>
    row.kind === 'item'
      ? [row.key]
      : row.milestone?.dueDate === null || row.milestone === null
        ? []
        : [keyOf({ kind: 'milestone', id: row.milestone.id })],
  );
  const tabStop = active !== null && focusables.includes(active) ? active : (focusables[0] ?? null);

  const dates = [
    ...dated.flatMap((task) => [task.startDate, task.dueDate]),
    ...groups.map((group) => group.milestone?.dueDate ?? null),
    shownFrom,
  ].filter((date): date is string => date !== null);
  const range = timelineRange(zoom, dates, today);
  const width = xOf(shiftDate(range.to, 1), range.from, zoom);
  const units = unitsOf(zoom, range);

  // The timeline opens, zooms and grows with the first day shown kept at its left.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null) {
      element.scrollLeft = xOf(anchor.current, range.from, zoom);
    }
  }, [zoom, range.from]);

  /**
   * Keeps on the device where the roadmap is, its zoom and first day (AF-02), in place of the scrolling still to be
   * kept: kept later, or as the screen goes, it would put back the zoom it was scrolled in.
   */
  function keep(at: { zoom: RoadmapZoom; from: string }) {
    if (keeping.current !== null) {
      clearTimeout(keeping.current.timer);
      keeping.current = null;
    }
    void store.getState().keepRoadmapPlace(view.id, at);
  }

  function changeZoom(next: RoadmapZoom) {
    if (next === zoomRef.current) {
      return;
    }
    zoomRef.current = next;
    setShownFrom(anchor.current);
    setZoom(next);
    keep({ zoom: next, from: anchor.current });
  }

  // Ctrl and the wheel zoom (AF-02), the page not zoomed meanwhile: a listener that may prevent it, so not React's.
  useEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) {
        return;
      }
      event.preventDefault();
      changeZoom(event.deltaY < 0 ? zoomIn(zoomRef.current) : zoomOut(zoomRef.current));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
    };
  });

  useEffect(
    () => () => {
      const waiting = keeping.current;
      if (waiting !== null) {
        clearTimeout(waiting.timer);
        void store.getState().keepRoadmapPlace(view.id, waiting.at);
      }
    },
    [store, view.id],
  );

  function onScroll(event: UIEvent<HTMLDivElement>) {
    anchor.current = dayAt(event.currentTarget.scrollLeft, range.from, zoom);
    const at = { zoom, from: anchor.current };
    if (keeping.current !== null) {
      clearTimeout(keeping.current.timer);
    }
    keeping.current = {
      at,
      timer: setTimeout(() => {
        keeping.current = null;
        keep(at);
      }, KEEP_DELAY),
    };
  }

  function goToToday() {
    anchor.current = firstShownDay(zoom, today);
    setShownFrom(anchor.current);
    if (scroller.current !== null) {
      scroller.current.scrollLeft = xOf(anchor.current, range.from, zoom);
    }
    keep({ zoom, from: anchor.current });
  }

  // A work item placed from the undated list takes the focus once it shows on the timeline.
  useEffect(() => {
    const key = focusAfter.current;
    if (key === null) {
      return;
    }
    const found = grid.current?.querySelector<HTMLElement>(`[data-cell="${key}"]`);
    if (found !== null && found !== undefined) {
      focusAfter.current = null;
      found.focus();
    }
  });

  const tasksById = new Map(dated.map((task) => [task.id, task]));

  /** Counts a change of `key` saved; once none waits, its draft goes, the board's own state showing. */
  function settled(key: string, forget: () => void) {
    const left = (pending.current.get(key) ?? 1) - 1;
    if (left === 0) {
      pending.current.delete(key);
      forget();
    } else {
      pending.current.set(key, left);
    }
  }

  /** Gives the work item `task` the dates `next`, as shown at once, saved as its own edit, and said once saved. */
  function saveItem(task: Task, next: ItemDates) {
    const changes = {
      ...(next.startDate === task.startDate ? {} : { startDate: next.startDate }),
      ...(next.dueDate === task.dueDate ? {} : { dueDate: next.dueDate }),
    };
    const key = keyOf({ kind: 'item', id: task.id });
    pending.current.set(key, (pending.current.get(key) ?? 0) + 1);
    setDrafts((before) => new Map(before).set(task.id, next));
    void store
      .getState()
      .setItemDates(task.id, changes)
      .then((saved) => {
        settled(key, () => {
          setDrafts((before) => {
            const after = new Map(before);
            after.delete(task.id);
            return after;
          });
        });
        if (saved) {
          setSaid(`${itemLabel({ ...task, ...next })}.`);
        }
      });
  }

  /** Gives the milestone `milestone` the due date `dueDate`, as its marker shows at once, saved as its own edit. */
  function saveMilestone(milestone: RoadmapMilestone, dueDate: string) {
    const key = keyOf({ kind: 'milestone', id: milestone.id });
    pending.current.set(key, (pending.current.get(key) ?? 0) + 1);
    setMilestoneDrafts((before) => new Map(before).set(milestone.id, dueDate));
    void store
      .getState()
      .setMilestoneDue(milestone.id, dueDate)
      .then((saved) => {
        settled(key, () => {
          setMilestoneDrafts((before) => {
            const after = new Map(before);
            after.delete(milestone.id);
            return after;
          });
        });
        if (saved) {
          setSaid(`${milestoneLabel({ ...milestone, dueDate })}.`);
        }
      });
  }

  /** The dates `part` of `target` dragged `days` days take: a work item's (AF-01), or a milestone's due date. */
  function movedBy(target: Target, part: DragPart, days: number): Preview | null {
    if (target.kind === 'item') {
      const task = tasksById.get(target.id);
      const next = task === undefined ? null : draggedDates(task, part, days);
      return next === null ? null : { kind: 'item', id: target.id, dates: next };
    }
    const due = milestones.find((milestone) => milestone.id === target.id)?.dueDate ?? null;
    return due === null || days === 0 ? null : { kind: 'milestone', id: target.id, dueDate: shiftDate(due, days) };
  }

  function commit(change: Preview | null) {
    if (change?.kind === 'item') {
      const task = tasksById.get(change.id);
      if (task !== undefined) {
        saveItem(task, change.dates);
      }
    } else if (change?.kind === 'milestone') {
      const milestone = milestones.find((each) => each.id === change.id);
      if (milestone !== undefined) {
        saveMilestone(milestone, change.dueDate);
      }
    }
  }

  /** Places the undated work item `task` from the day `day`, for one unit of the zoom (step 3). */
  function placeItem(task: Task, day: string) {
    focusAfter.current = keyOf({ kind: 'item', id: task.id });
    saveItem(task, placementOf(zoom, day));
  }

  /** The day of the timeline under the pointer at `x`, `y`; null when it is not over the timeline's days. */
  function dayUnder(x: number, y: number): string | null {
    const box = scroller.current?.getBoundingClientRect();
    const origin = axis.current?.getBoundingClientRect();
    const titles = corner.current?.getBoundingClientRect();
    if (box === undefined || origin === undefined || titles === undefined) {
      return null;
    }
    if (y < box.top || y > box.bottom || x > box.right || x < Math.max(box.left, titles.right)) {
      return null;
    }
    const day = dayAt(x - origin.left, range.from, zoom);
    return day < range.from || day > range.to ? null : day;
  }

  /** Gives a drag up: Escape, or the pointer cancelled, or let go; what it showed goes. */
  function giveUp() {
    drag.current = null;
    setPreview(null);
    window.removeEventListener('keydown', onEscape, true);
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    clickDragged.current = false;
    if (event.button !== 0 || !(event.target instanceof Element)) {
      return;
    }
    const pressed = event.target.closest<HTMLElement>('[data-part]');
    const cellKey = pressed?.closest<HTMLElement>('[data-cell]')?.dataset.cell;
    const target = cellKey === undefined ? null : targetOf(cellKey);
    const undatedId = event.target.closest<HTMLElement>('[data-undated]')?.dataset.undated;
    const part = pressed?.dataset.part as DragPart | undefined;
    const dragged =
      target !== null && part !== undefined
        ? { target, part }
        : undatedId === undefined
          ? null
          : { target: { kind: 'undated' as const, id: undatedId }, part: 'move' as const };
    if (dragged === null) {
      return;
    }
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false, ...dragged };
    // The pointer stays the drag's while it is held, wherever it goes (not in every engine: then it is followed here).
    event.target.setPointerCapture(event.pointerId);
    window.addEventListener('keydown', onEscape, true);
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const held = drag.current;
    if (held?.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - held.x;
    if (!held.moved && Math.hypot(dx, event.clientY - held.y) < THRESHOLD) {
      return;
    }
    held.moved = true;
    if (held.target.kind === 'undated') {
      const task = undated.find((each) => each.id === held.target.id);
      setPreview({
        kind: 'undated',
        id: held.target.id,
        title: task === undefined ? '' : titleOf(task),
        day: dayUnder(event.clientX, event.clientY),
        x: event.clientX,
        y: event.clientY,
      });
      return;
    }
    const days = Math.round(dx / DAY_WIDTH[zoom]);
    setPreview(movedBy(held.target, held.part, days));
  }

  function onPointerUp(event: PointerEvent<HTMLElement>) {
    const held = drag.current;
    if (held?.pointerId !== event.pointerId) {
      return;
    }
    giveUp();
    if (!held.moved) {
      return;
    }
    clickDragged.current = true;
    if (held.target.kind === 'undated') {
      const task = undated.find((each) => each.id === held.target.id);
      const day = dayUnder(event.clientX, event.clientY);
      if (task !== undefined && day !== null) {
        placeItem(task, day);
      }
      return;
    }
    commit(movedBy(held.target, held.part, Math.round((event.clientX - held.x) / DAY_WIDTH[zoom])));
  }

  function onPointerCancel(event: PointerEvent<HTMLElement>) {
    if (drag.current?.pointerId === event.pointerId) {
      giveUp();
    }
  }

  function focusCell(key: string | undefined) {
    if (key !== undefined) {
      grid.current?.querySelector<HTMLElement>(`[data-cell="${key}"]`)?.focus();
    }
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const key = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-cell]')?.dataset.cell : null;
    const target = key === null || key === undefined ? null : targetOf(key);
    if (key === null || key === undefined || target === null) {
      return;
    }
    const at = focusables.indexOf(key);
    const moves: Record<string, number> = {
      ArrowDown: Math.min(focusables.length - 1, at + 1),
      ArrowUp: Math.max(0, at - 1),
      Home: 0,
      End: focusables.length - 1,
    };
    if (event.key in moves && !event.altKey) {
      event.preventDefault();
      focusCell(focusables[moves[event.key] ?? at]);
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : -1;
      const part: DragPart = event.altKey ? (event.shiftKey ? 'due' : 'start') : 'move';
      const days = step * (event.shiftKey && !event.altKey ? 7 : 1);
      commit(movedBy(target, target.kind === 'milestone' ? 'move' : part, days));
      return;
    }
    if (event.key === 'Enter' && target.kind === 'item') {
      const task = tasksById.get(target.id);
      if (task !== undefined && onOpenTask !== undefined) {
        event.preventDefault();
        onOpenTask(task);
      }
    }
  }

  function onGridFocus(event: FocusEvent<HTMLDivElement>) {
    const cell = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-cell]') : null;
    if (cell?.dataset.cell !== undefined) {
      setActive(cell.dataset.cell);
      // The item focused is brought into view: the cell is as wide as the timeline, its shape not always shown.
      cell.querySelector<HTMLElement>('[data-part="move"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function onRegionKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      changeZoom(zoomIn(zoomRef.current));
    } else if (event.key === '-') {
      event.preventDefault();
      changeZoom(zoomOut(zoomRef.current));
    }
  }

  const left = (date: string) => xOf(date, range.from, zoom);
  const dayWidth = DAY_WIDTH[zoom];

  /**
   * The shape of a work item with `dates`, its title `title`: a bar with its two ends, or a point with its start handle,
   * or a point at its start. What a drag under way shows is drawn over it, `preview`, nothing of it to press.
   */
  function drawItem(dates: ItemDates, title: string, done: boolean, preview: boolean) {
    const shape = shapeOf(dates);
    const classes = (base: string) => `${base}${done ? ' done' : ''}${preview ? ' roadmap-preview' : ''}`;
    const part = (name: DragPart) => (preview ? {} : { 'data-part': name });
    if (shape === 'bar' && dates.startDate !== null && dates.dueDate !== null) {
      return (
        <div
          className={classes('roadmap-bar')}
          {...part('move')}
          style={{
            left: `${String(left(dates.startDate))}px`,
            width: `${String(left(shiftDate(dates.dueDate, 1)) - left(dates.startDate))}px`,
          }}
        >
          {preview ? null : <span className="roadmap-end roadmap-end-start" data-part="start" />}
          <span className="roadmap-bar-title" aria-hidden="true">
            {title}
          </span>
          {preview ? null : <span className="roadmap-end roadmap-end-due" data-part="due" />}
        </div>
      );
    }
    if (shape === null) {
      return null;
    }
    const x = left((shape === 'point' ? dates.dueDate : dates.startDate) ?? today) + dayWidth / 2;
    return (
      <>
        {shape === 'point' && !preview ? (
          <span
            className="roadmap-handle"
            data-part="start"
            title="Drag to give it a start date"
            style={{ left: `${String(x)}px` }}
          />
        ) : null}
        <div
          className={classes(shape === 'start' ? 'roadmap-point roadmap-point-start' : 'roadmap-point')}
          {...part('move')}
          style={{ left: `${String(x)}px` }}
        />
        {preview ? null : (
          <span className="roadmap-point-title" aria-hidden="true" style={{ left: `${String(x)}px` }}>
            {title}
          </span>
        )}
      </>
    );
  }

  function itemCell(task: Task) {
    const key = keyOf({ kind: 'item', id: task.id });
    const dragged = preview?.kind === 'item' && preview.id === task.id ? preview.dates : null;
    return (
      <div
        role="gridcell"
        className={`roadmap-track${dragged === null ? '' : ' roadmap-dragging'}`}
        data-cell={key}
        tabIndex={tabStop === key ? 0 : -1}
        aria-roledescription={shapeOf(task) === 'bar' ? 'bar' : 'point'}
        aria-label={itemLabel(task)}
      >
        {drawItem(task, titleOf(task), task.done, false)}
        {dragged === null ? null : drawItem(dragged, titleOf(task), task.done, true)}
      </div>
    );
  }

  function headingCell(milestone: RoadmapMilestone | null) {
    if (milestone?.dueDate === null || milestone === null) {
      return <div role="gridcell" className="roadmap-track" />;
    }
    const key = keyOf({ kind: 'milestone', id: milestone.id });
    const dragged = preview?.kind === 'milestone' && preview.id === milestone.id ? preview.dueDate : null;
    const marker = (due: string, shown: boolean) => (
      <div
        className={`roadmap-marker${milestone.closed ? ' done' : ''}${shown ? ' roadmap-preview' : ''}`}
        {...(shown ? {} : { 'data-part': 'move' })}
        style={{ left: `${String(left(due) + dayWidth / 2)}px` }}
      />
    );
    return (
      <div
        role="gridcell"
        className={`roadmap-track${dragged === null ? '' : ' roadmap-dragging'}`}
        data-cell={key}
        tabIndex={tabStop === key ? 0 : -1}
        aria-roledescription="milestone"
        aria-label={milestoneLabel(milestone)}
      >
        {marker(milestone.dueDate, false)}
        {dragged === null ? null : marker(dragged, true)}
      </div>
    );
  }

  const nothing = rows.length === 0 && undated.length === 0;
  return (
    <section
      aria-label={view.name}
      className="roadmap"
      onKeyDown={onRegionKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <div className="roadmap-toolbar">
        <div role="group" aria-label="Zoom" className="view-switcher">
          {(Object.keys(ZOOM_NAMES) as RoadmapZoom[]).map((each) => (
            <button
              key={each}
              type="button"
              aria-pressed={zoom === each}
              onClick={() => {
                changeZoom(each);
              }}
            >
              {ZOOM_NAMES[each]}
            </button>
          ))}
        </div>
        <button type="button" onClick={goToToday}>
          Today
        </button>
      </div>
      <p id={hintId} className="visually-hidden">
        The up and down arrow keys go from one work item or milestone to the next. The left and right arrow keys move
        the one focused by a day, with Shift by a week; with Alt they move its start date only, with Alt and Shift its
        due date only. Enter opens a work item. Plus and minus zoom in and out.
      </p>
      {nothing ? <p className="board-empty">No work items in this view.</p> : null}
      <div ref={scroller} className="roadmap-scroller" onScroll={onScroll}>
        <div className="roadmap-canvas" style={{ width: `calc(var(--roadmap-label) + ${String(width)}px)` }}>
          <div className="roadmap-head" aria-hidden="true">
            <div ref={corner} className="roadmap-corner" />
            <div ref={axis} className="roadmap-axis" style={{ width: `${String(width)}px` }}>
              {units.map((unit) => (
                <div
                  key={unit.start}
                  className="roadmap-unit"
                  style={{ left: `${String(left(unit.start))}px`, width: `${String(unit.days * dayWidth)}px` }}
                >
                  <span>{unit.label}</span> <span className="roadmap-unit-detail">{unit.detail}</span>
                </div>
              ))}
            </div>
          </div>
          <div
            ref={grid}
            role="grid"
            aria-label="Timeline"
            aria-describedby={hintId}
            className="roadmap-rows"
            onKeyDown={onGridKeyDown}
            onFocus={onGridFocus}
          >
            {rows.map((row) =>
              row.kind === 'heading' ? (
                <div key={row.key} role="row" className="roadmap-row roadmap-group">
                  <div role="rowheader" className="roadmap-title">
                    {row.name}
                  </div>
                  {headingCell(row.milestone)}
                </div>
              ) : (
                <div key={row.key} role="row" className="roadmap-row">
                  <div role="rowheader" className="roadmap-title">
                    {onOpenTask === undefined ? (
                      titleOf(row.task)
                    ) : (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => {
                          onOpenTask(row.task);
                        }}
                      >
                        {titleOf(row.task)}
                      </button>
                    )}
                  </div>
                  {itemCell(row.task)}
                </div>
              ),
            )}
            <div
              className="roadmap-today"
              aria-hidden="true"
              style={{ left: `calc(var(--roadmap-label) + ${String(left(today) + dayWidth / 2)}px)` }}
            />
            {preview?.kind === 'undated' && preview.day !== null ? (
              <div
                className="roadmap-guide"
                aria-hidden="true"
                style={{ left: `calc(var(--roadmap-label) + ${String(left(preview.day))}px)` }}
              />
            ) : null}
          </div>
        </div>
      </div>
      {undated.length === 0 ? null : (
        <section aria-label="No dates" className="roadmap-undated">
          <h2>No dates</h2>
          <p id={undatedHintId} className="field-hint">
            Drag one onto the timeline, or press Enter on it, to give it dates from that day, or from today: one{' '}
            {zoom === 'weeks' ? 'week' : zoom === 'months' ? 'month' : 'quarter'}.
          </p>
          <ul aria-label="Work items with no dates" className="roadmap-undated-items">
            {undated.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  data-undated={task.id}
                  aria-describedby={undatedHintId}
                  onClick={() => {
                    // A press that was a drag is not a click: the drop placed it, or left it.
                    if (clickDragged.current) {
                      clickDragged.current = false;
                      return;
                    }
                    placeItem(task, today);
                  }}
                >
                  {titleOf(task)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {preview?.kind === 'undated' ? (
        <p
          className="roadmap-ghost"
          aria-hidden="true"
          style={{ left: `${String(preview.x + 12)}px`, top: `${String(preview.y + 12)}px` }}
        >
          {preview.day === null ? preview.title : `${preview.title}: from ${dayText(preview.day)}`}
        </p>
      ) : null}
      {problem === null ? null : <p role="alert">{problem.message}</p>}
      <p role="status" aria-label="Roadmap changes" className="board-placed">
        {said}
      </p>
    </section>
  );
}
