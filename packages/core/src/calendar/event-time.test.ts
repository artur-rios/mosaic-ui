import { describe, expect, it } from 'vitest';

import { isTimeZone, wallClock, zonedInstant } from './event-time';

// An event's times (UC-41, §4.13): instants, shown and entered as the wall clock of a time zone. A repeating event's
// occurrences are counted on the wall clock of its rule's time zone (event-repeat.ts), so these turn one into the other
// across daylight-saving changes, as RFC 5545 says for a time that falls in a gap or an overlap.

describe('zonedInstant and wallClock (UC-41)', () => {
  it('given a wall-clock time in a zone, when it is turned into an instant and back, then the same time comes back, in summer and in winter', () => {
    // Arrange
    const zone = 'Europe/Lisbon';

    // Act
    const winter = zonedInstant('2026-12-14', '09:00', zone);
    const summer = zonedInstant('2026-07-14', '09:00', zone);

    // Assert
    expect(new Date(winter).toISOString()).toBe('2026-12-14T09:00:00.000Z');
    expect(new Date(summer).toISOString()).toBe('2026-07-14T08:00:00.000Z');
    expect(wallClock(winter, zone)).toEqual({ date: '2026-12-14', time: '09:00' });
    expect(wallClock(summer, zone)).toEqual({ date: '2026-07-14', time: '09:00' });
  });

  it('given a time in the hour the clocks skip in spring, when it is turned into an instant, then it is read with the offset before the gap, an hour later on the clock (RFC 5545)', () => {
    // Arrange: New York moves from 02:00 to 03:00 on 8 March 2026.
    const zone = 'America/New_York';

    // Act
    const instant = zonedInstant('2026-03-08', '02:30', zone);

    // Assert
    expect(new Date(instant).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(wallClock(instant, zone)).toEqual({ date: '2026-03-08', time: '03:30' });
  });

  it('given a time the clocks show twice in autumn, when it is turned into an instant, then the first of the two is meant (RFC 5545)', () => {
    // Arrange: New York moves from 02:00 back to 01:00 on 1 November 2026.
    const zone = 'America/New_York';

    // Act
    const instant = zonedInstant('2026-11-01', '01:30', zone);

    // Assert
    expect(new Date(instant).toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('given zones that exist and some that do not, when they are checked, then only the zones the device knows pass', () => {
    // Arrange, Act and Assert
    expect(isTimeZone('Europe/Lisbon')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('')).toBe(false);
  });
});
