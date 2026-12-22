import { describe, expect, it } from 'vitest';

import {
  FeedNotCalendarError,
  FeedTooManyEventsError,
  MAX_FEED_EVENTS,
  feedOccurrencesBetween,
  parseFeed,
  type SubscribedOccurrence,
} from './calendar-feed';

// UC-43 step 4 (FR-CA-09, FR-CA-10): a subscribed calendar's feed is parsed on the device, by ical.js, into its events:
// timed and all-day, in UTC, an IANA time zone, a time zone the feed describes itself (VTIMEZONE) or floating; repeating
// by RRULE and RDATE, less EXDATE, with occurrences changed or cancelled on their own (RECURRENCE-ID). Its occurrences
// are read for the days the calendar shows, never stored. A feed that is no calendar, or holds more events than the
// cap, is refused (AF-03).

const ZONE = 'Europe/Lisbon';

function calendar(...components: string[]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...components, 'END:VCALENDAR', ''].join('\r\n');
}

function vevent(...lines: string[]): string {
  return ['BEGIN:VEVENT', 'DTSTAMP:20261201T000000Z', ...lines, 'END:VEVENT'].join('\r\n');
}

const between = (feed: string, from: string, to: string, zone = ZONE): SubscribedOccurrence[] =>
  feedOccurrencesBetween(parseFeed(feed), from, to, zone);

const iso = (at: number) => new Date(at).toISOString();

const starts = (occurrences: SubscribedOccurrence[]) =>
  occurrences.map(({ when }) => (when.allDay ? when.date : iso(when.start)));

describe('parsing a feed', () => {
  it('given a timed event in UTC, when read, then it is at its instants with its title, place and description', () => {
    // Arrange
    const feed = calendar(
      vevent(
        'UID:standup@example',
        'DTSTART:20261210T090000Z',
        'DTEND:20261210T091500Z',
        'SUMMARY:Stand-up',
        'LOCATION:Room 4',
        'DESCRIPTION:Daily\\, short.\\nBring <b>notes</b>.',
      ),
    );

    // Act
    const occurrences = between(feed, '2026-12-10', '2026-12-10');

    // Assert
    expect(occurrences).toEqual([
      {
        uid: 'standup@example',
        occurrence: null,
        title: 'Stand-up',
        when: { allDay: false, start: Date.parse('2026-12-10T09:00:00Z'), end: Date.parse('2026-12-10T09:15:00Z') },
        lastDate: null,
        place: 'Room 4',
        description: 'Daily, short.\nBring <b>notes</b>.',
        repeating: false,
      },
    ]);
  });

  it('given an event in an IANA time zone, when read, then its wall clock is that zone’s', () => {
    // Arrange
    const feed = calendar(
      vevent('UID:a', 'DTSTART;TZID=Europe/Berlin:20261210T090000', 'DTEND;TZID=Europe/Berlin:20261210T100000'),
    );

    // Act
    const [occurrence] = between(feed, '2026-12-10', '2026-12-10');

    // Assert
    expect(occurrence?.when).toEqual({
      allDay: false,
      start: Date.parse('2026-12-10T08:00:00Z'),
      end: Date.parse('2026-12-10T09:00:00Z'),
    });
    expect(occurrence?.title).toBe('Untitled event');
  });

  it('given an event in a time zone the feed describes itself, when read, then the description is used', () => {
    // Arrange
    const feed = calendar(
      [
        'BEGIN:VTIMEZONE',
        'TZID:Custom Plus Five',
        'BEGIN:STANDARD',
        'DTSTART:19700101T000000',
        'TZOFFSETFROM:+0500',
        'TZOFFSETTO:+0500',
        'END:STANDARD',
        'END:VTIMEZONE',
      ].join('\r\n'),
      vevent('UID:a', 'DTSTART;TZID=Custom Plus Five:20261210T090000', 'DTEND;TZID=Custom Plus Five:20261210T100000'),
    );

    // Act
    const [occurrence] = between(feed, '2026-12-10', '2026-12-10');

    // Assert
    expect(occurrence?.when).toMatchObject({ start: Date.parse('2026-12-10T04:00:00Z') });
  });

  it.each([
    ['floating', 'DTSTART:20261210T090000'],
    ['in a time zone neither this device nor the feed knows', 'DTSTART;TZID=Nowhere/Special:20261210T090000'],
  ])('given an event %s, when read, then it is on the device’s clock', (_, start) => {
    // Arrange
    const feed = calendar(vevent('UID:a', start, 'DURATION:PT30M'));

    // Act
    const [occurrence] = between(feed, '2026-12-10', '2026-12-10', 'America/New_York');

    // Assert
    expect(occurrence?.when).toEqual({
      allDay: false,
      start: Date.parse('2026-12-10T14:00:00Z'),
      end: Date.parse('2026-12-10T14:30:00Z'),
    });
  });

  it('given an all-day event of three days, when read, then it is on its first day until its last', () => {
    // Arrange
    const feed = calendar(
      vevent('UID:a', 'DTSTART;VALUE=DATE:20261209', 'DTEND;VALUE=DATE:20261212', 'SUMMARY:Conference'),
      vevent('UID:b', 'DTSTART;VALUE=DATE:20261215', 'SUMMARY:Holiday'),
    );

    // Act
    const occurrences = between(feed, '2026-12-01', '2026-12-31');

    // Assert
    expect(occurrences.map(({ title, when, lastDate }) => ({ title, when, lastDate }))).toEqual([
      { title: 'Conference', when: { allDay: true, date: '2026-12-09' }, lastDate: '2026-12-11' },
      { title: 'Holiday', when: { allDay: true, date: '2026-12-15' }, lastDate: null },
    ]);
  });

  it('given an all-day event that started before the range and ends in it, when read, then it is there', () => {
    // Arrange
    const feed = calendar(vevent('UID:a', 'DTSTART;VALUE=DATE:20261209', 'DTEND;VALUE=DATE:20261212'));

    // Act
    const occurrences = between(feed, '2026-12-11', '2026-12-20');

    // Assert
    expect(starts(occurrences)).toEqual(['2026-12-09']);
  });

  it('given a cancelled event, when read, then it is not there', () => {
    // Arrange
    const feed = calendar(vevent('UID:a', 'DTSTART:20261210T090000Z', 'STATUS:CANCELLED'));

    // Act
    const occurrences = between(feed, '2026-12-10', '2026-12-10');

    // Assert
    expect(occurrences).toEqual([]);
  });

  it('given events outside the range, when read, then only those starting in it are there', () => {
    // Arrange
    const feed = calendar(
      vevent('UID:a', 'DTSTART:20261209T235900Z', 'DTEND:20261210T003000Z'),
      vevent('UID:b', 'DTSTART:20261210T120000Z'),
      vevent('UID:c', 'DTSTART:20261211T000000Z'),
    );

    // Act
    const occurrences = between(feed, '2026-12-10', '2026-12-10', 'UTC');

    // Assert
    expect(occurrences.map(({ uid }) => uid)).toEqual(['b']);
  });
});

describe('a repeating event of a feed', () => {
  const weekly = vevent(
    'UID:weekly@example',
    'DTSTART;TZID=America/New_York:20261005T090000',
    'DTEND;TZID=America/New_York:20261005T093000',
    'RRULE:FREQ=WEEKLY;COUNT=6',
    'SUMMARY:Planning',
  );

  it('given a weekly rule across a daylight-saving change, when read, then it stays at its local time', () => {
    // Act
    const occurrences = between(calendar(weekly), '2026-10-01', '2026-11-30', 'America/New_York');

    // Assert
    expect(starts(occurrences)).toEqual([
      '2026-10-05T13:00:00.000Z',
      '2026-10-12T13:00:00.000Z',
      '2026-10-19T13:00:00.000Z',
      '2026-10-26T13:00:00.000Z',
      '2026-11-02T14:00:00.000Z',
      '2026-11-09T14:00:00.000Z',
    ]);
    expect(occurrences.every(({ repeating }) => repeating)).toBe(true);
    expect(occurrences[0]?.occurrence).toBe('2026-10-05T13:00:00.000Z');
  });

  it('given dates excluded, in UTC or in its zone, when read, then those occurrences are not there', () => {
    // Arrange
    const feed = calendar(
      weekly.replace(
        'SUMMARY:Planning',
        'EXDATE;TZID=America/New_York:20261012T090000\r\nEXDATE:20261102T140000Z,20261109T140000Z\r\nSUMMARY:Planning',
      ),
    );

    // Act
    const occurrences = between(feed, '2026-10-01', '2026-11-30', 'America/New_York');

    // Assert
    expect(starts(occurrences)).toEqual([
      '2026-10-05T13:00:00.000Z',
      '2026-10-19T13:00:00.000Z',
      '2026-10-26T13:00:00.000Z',
    ]);
  });

  it('given an occurrence changed on its own and one cancelled, when read, then each is as its own says', () => {
    // Arrange
    const feed = calendar(
      weekly,
      vevent(
        'UID:weekly@example',
        'RECURRENCE-ID;TZID=America/New_York:20261019T090000',
        'DTSTART;TZID=America/New_York:20261020T150000',
        'DTEND;TZID=America/New_York:20261020T160000',
        'SUMMARY:Planning (moved)',
      ),
      vevent('UID:weekly@example', 'RECURRENCE-ID:20261026T130000Z', 'DTSTART:20261026T130000Z', 'STATUS:CANCELLED'),
    );

    // Act
    const occurrences = between(feed, '2026-10-01', '2026-10-31', 'America/New_York');

    // Assert
    expect(
      occurrences.map(({ title, when, occurrence }) => [title, when.allDay ? '' : iso(when.start), occurrence]),
    ).toEqual([
      ['Planning', '2026-10-05T13:00:00.000Z', '2026-10-05T13:00:00.000Z'],
      ['Planning', '2026-10-12T13:00:00.000Z', '2026-10-12T13:00:00.000Z'],
      ['Planning (moved)', '2026-10-20T19:00:00.000Z', '2026-10-19T13:00:00.000Z'],
    ]);
  });

  it('given an occurrence moved into the range from outside it, when read, then it is there', () => {
    // Arrange
    const feed = calendar(
      weekly,
      vevent(
        'UID:weekly@example',
        'RECURRENCE-ID;TZID=America/New_York:20261109T090000',
        'DTSTART;TZID=America/New_York:20261030T090000',
        'SUMMARY:Pulled forward',
      ),
    );

    // Act
    const occurrences = between(feed, '2026-10-30', '2026-10-30', 'America/New_York');

    // Assert
    expect(occurrences.map(({ title }) => title)).toEqual(['Pulled forward']);
  });

  it('given an all-day yearly rule with extra dates, when read, then each date is there once', () => {
    // Arrange
    const feed = calendar(
      vevent(
        'UID:birthday',
        'DTSTART;VALUE=DATE:20201212',
        'RRULE:FREQ=YEARLY',
        'RDATE;VALUE=DATE:20261224,20201212',
        'SUMMARY:Birthday',
      ),
    );

    // Act
    const occurrences = between(feed, '2026-12-01', '2026-12-31');

    // Assert
    expect(starts(occurrences)).toEqual(['2026-12-12', '2026-12-24']);
  });

  it('given a rule that never ends, when a range is read, then only its occurrences are read', () => {
    // Arrange
    const feed = calendar(vevent('UID:daily', 'DTSTART:20200101T080000Z', 'RRULE:FREQ=DAILY'));

    // Act
    const occurrences = between(feed, '2026-12-01', '2026-12-07', 'UTC');

    // Assert
    expect(occurrences).toHaveLength(7);
  });

  it('given a rule this device cannot read, when read, then the event is its one occurrence', () => {
    // Arrange
    const feed = calendar(vevent('UID:a', 'DTSTART:20261210T090000Z', 'RRULE:FREQ=SOMETIMES'));

    // Act
    const occurrences = between(feed, '2026-12-01', '2026-12-31', 'UTC');

    // Assert
    expect(starts(occurrences)).toEqual(['2026-12-10T09:00:00.000Z']);
  });
});

describe('a feed that cannot be shown', () => {
  it.each([
    ['text that is no calendar', '<html><body>Sign in</body></html>'],
    ['an empty answer', ''],
    ['another kind of iCalendar object', 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Ada\r\nEND:VCARD\r\n'],
  ])('given %s, when parsed, then it is refused as no calendar', (_, text) => {
    // Act
    const parsing = () => parseFeed(text);

    // Assert
    expect(parsing).toThrow(FeedNotCalendarError);
  });

  it('given more events than the cap, when parsed, then it is refused saying the cap', () => {
    // Arrange
    const events = Array.from({ length: MAX_FEED_EVENTS + 1 }, (_, index) =>
      vevent(`UID:${String(index)}`, 'DTSTART:20261210T090000Z'),
    );

    // Act
    const parsing = () => parseFeed(calendar(...events));

    // Assert
    expect(parsing).toThrow(FeedTooManyEventsError);
    expect(parsing).toThrow('20,000');
  });

  it('given events without a start, when parsed, then those alone are left out', () => {
    // Arrange
    const feed = calendar(vevent('UID:a', 'SUMMARY:No start'), vevent('UID:b', 'DTSTART:20261210T090000Z'));

    // Act
    const occurrences = between(feed, '2026-12-10', '2026-12-10', 'UTC');

    // Assert
    expect(occurrences.map(({ uid }) => uid)).toEqual(['b']);
  });
});
