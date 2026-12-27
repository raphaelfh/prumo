import {afterEach, beforeEach, vi, type MockInstance} from 'vitest';

let time = 0;

/**
 * Stops the clock `useAnswerGuard` reads: call once at the top of a test file. Its time passes only
 * with `quiet`, so a press is within the quiet of a record, or after it, on any machine.
 */
export function stopAnswerClock() {
  let now: MockInstance<typeof performance.now>;
  beforeEach(() => {
    time = performance.now();
    now = vi.spyOn(performance, 'now').mockImplementation(() => time);
  });
  afterEach(() => now.mockRestore());
}

/** Lets the time of the guard pass. First wait for what starts it: the record, or the focus on Retry. */
export const quiet = () => {
  time += 1000;
};
