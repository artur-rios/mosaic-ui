// Where entries at a time sit in the week and day views' hours (UC-40, FR-CA-01): at their time, and side by side when
// their times overlap, each in a lane of its group, so none hides another. A work item has a due time and no end: it
// takes WORK_ITEM_MINUTES there. Mosaic's events (UC-41) bring their own ends.

/** How long a work item at its due time takes in the hours: enough for one line. */
export const WORK_ITEM_MINUTES = 30;

/** Minutes after midnight of a time written HH:MM. */
export function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

/** Something in the hours: from `start` to `end`, in minutes after midnight. */
export interface Timed {
  start: number;
  end: number;
}

/**
 * Lays out `items` in lanes: by start, the longer first at one start; each takes the first lane free at its start, and
 * a group of items overlapping one another, directly or through others, shares its number of lanes. In that order.
 */
export function lanesOf<T extends Timed>(items: readonly T[]): { item: T; lane: number; lanes: number }[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const laid: { item: T; lane: number; lanes: number }[] = [];
  let group: { item: T; lane: number; lanes: number }[] = [];
  let groupEnd = -1;
  let laneEnds: number[] = [];
  const close = () => {
    for (const each of group) {
      each.lanes = laneEnds.length;
    }
    laid.push(...group);
    group = [];
    laneEnds = [];
  };
  for (const item of sorted) {
    if (item.start >= groupEnd) {
      close();
    }
    let lane = laneEnds.findIndex((end) => end <= item.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(item.end);
    } else {
      laneEnds[lane] = item.end;
    }
    group.push({ item, lane, lanes: 0 });
    groupEnd = Math.max(groupEnd, item.end);
  }
  close();
  return laid;
}
