/**
 * The time, injected wherever the core needs it (session expiry, Trash expiry, recurrence, Pomodoro), so that
 * tests set it instead of waiting (the Testing Specification, §6.1).
 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};
