import type { Clock } from '../platform/clock';

/** A clock that stands still until the test sets or advances it. */
export class FakeClock implements Clock {
  private current: number;

  constructor(start: Date) {
    this.current = start.getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  set(time: Date): void {
    this.current = time.getTime();
  }

  advance(milliseconds: number): void {
    this.current += milliseconds;
  }
}
