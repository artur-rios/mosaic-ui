import { randomUUID } from 'node:crypto';

/**
 * The journeys' calendar provider (support/fake-calendar.mjs): a feed published under a name of its own, at the
 * address mosaic-api reaches it by on its network, and at the one this computer reaches it by.
 */
export interface PublishedFeed {
  /** Where mosaic-api's pass-through fetches it: the address the web version subscribes to. */
  serverAddress: string;
  /** Where this computer fetches it: the address an installed app or the CLI subscribes to. */
  hostAddress: string;
  /** Publishes `ics` as the feed, replacing the one before. */
  publish(ics: string): Promise<void>;
}

/** A new feed of the fake provider, published with `ics`. */
export async function publishedFeed(ics: string): Promise<PublishedFeed> {
  const name = randomUUID();
  const host = process.env.MOSAIC_E2E_CALENDAR_URL ?? '';
  const hostAddress = `${host}/feeds/${name}.ics`;
  const publish = async (text: string) => {
    const response = await fetch(hostAddress, { method: 'PUT', body: text });
    if (!response.ok) {
      throw new Error(`The fake calendar did not take the feed: ${String(response.status)}.`);
    }
  };
  await publish(ics);
  return { serverAddress: `http://calendar:8080/feeds/${name}.ics`, hostAddress, publish };
}

/** A day as an iCalendar date: YYYYMMDD from YYYY-MM-DD. */
function icalDay(date: string): string {
  return date.replaceAll('-', '');
}

/** An iCalendar feed of one event on `date`, from `start` to `end` (HH:MM) on the reader's clock. */
export function oneEventFeed({
  uid,
  title,
  date,
  start,
  end,
  place,
  description,
}: {
  uid: string;
  title: string;
  date: string;
  start: string;
  end: string;
  place: string;
  description: string;
}): string {
  const at = (time: string) => `${icalDay(date)}T${time.replace(':', '')}00`;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mosaic e2e//Fake calendar//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261201T000000Z',
    `DTSTART:${at(start)}`,
    `DTEND:${at(end)}`,
    `SUMMARY:${title}`,
    `LOCATION:${place}`,
    `DESCRIPTION:${description}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
