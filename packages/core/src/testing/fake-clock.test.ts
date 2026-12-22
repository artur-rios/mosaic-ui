import { describe, expect, it } from 'vitest';

import { FakeClock } from './fake-clock';

describe('FakeClock', () => {
  it('given a start time, when asked for now, then answers it until moved', () => {
    // Arrange
    const clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));

    // Act
    const first = clock.now();
    const second = clock.now();

    // Assert
    expect(first.toISOString()).toBe('2027-01-14T09:00:00.000Z');
    expect(second.toISOString()).toBe('2027-01-14T09:00:00.000Z');
  });

  it('given a clock, when advanced, then answers the later time', () => {
    // Arrange
    const clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));

    // Act
    clock.advance(90_000);

    // Assert
    expect(clock.now().toISOString()).toBe('2027-01-14T09:01:30.000Z');
  });

  it('given a clock, when set, then answers the new time', () => {
    // Arrange
    const clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));

    // Act
    clock.set(new Date('2027-02-01T00:00:00Z'));

    // Assert
    expect(clock.now().toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });

  it('given a returned date, when the caller changes it, then the clock keeps its time', () => {
    // Arrange
    const clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));

    // Act
    clock.now().setFullYear(1999);

    // Assert
    expect(clock.now().toISOString()).toBe('2027-01-14T09:00:00.000Z');
  });
});
