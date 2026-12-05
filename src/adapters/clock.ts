/** Source of the current time, injectable so timestamps are testable. */
export interface ClockPort {
  now(): Date;
}

export const systemClock: ClockPort = {
  now: () => new Date(),
};
