import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {renderHook} from '@testing-library/react';
import {useAnswerGuard} from './useAnswerGuard';

function setup() {
  return renderHook(({subject}) => useAnswerGuard(subject), {initialProps: {subject: 'group-1'}});
}

describe('useAnswerGuard', () => {
  beforeEach(() => vi.useFakeTimers({toFake: ['performance']}));
  afterEach(() => vi.useRealTimers());

  it.each([
    [349, false],
    [351, true],
  ])('%i ms after the subject appears, an answer is allowed: %s', (ms, allowed) => {
    const {result} = setup();
    vi.advanceTimersByTime(ms);
    expect(result.current('s')).toBe(allowed);
  });

  it('starts the quiet again when the subject changes, and not on a re-render', () => {
    const {result, rerender} = setup();
    vi.advanceTimersByTime(1000);
    rerender({subject: 'group-1'});
    expect(result.current('d')).toBe(true);
    rerender({subject: 'group-2'});
    vi.advanceTimersByTime(349);
    expect(result.current('s')).toBe(false);
    vi.advanceTimersByTime(2);
    expect(result.current('s')).toBe(true);
  });

  it.each([
    [599, false],
    [601, true],
  ])('%i ms after a key, the same key is allowed: %s, even on a new subject', (ms, allowed) => {
    const {result, rerender} = setup();
    vi.advanceTimersByTime(1000);
    expect(result.current('s')).toBe(true);
    rerender({subject: 'group-2'});
    vi.advanceTimersByTime(ms);
    expect(result.current('s')).toBe(allowed);
  });

  it('does not delay another key, and a refused press does not restart the wait', () => {
    const {result} = setup();
    vi.advanceTimersByTime(1000);
    expect(result.current('s')).toBe(true);
    expect(result.current('d')).toBe(true);
    vi.advanceTimersByTime(400);
    expect(result.current('s')).toBe(false);
    vi.advanceTimersByTime(201);
    expect(result.current('s')).toBe(true);
  });

  it('refuses every answer while there is no subject, and is quiet once it comes', () => {
    const {result, rerender} = renderHook(({subject}) => useAnswerGuard(subject), {
      initialProps: {subject: undefined as string | undefined},
    });
    vi.advanceTimersByTime(5000);
    expect(result.current('s')).toBe(false);
    rerender({subject: 'group-1'});
    vi.advanceTimersByTime(349);
    expect(result.current('d')).toBe(false);
    vi.advanceTimersByTime(2);
    expect(result.current('d')).toBe(true);
    rerender({subject: undefined});
    vi.advanceTimersByTime(5000);
    expect(result.current('d')).toBe(false);
  });

  describe('with the timing of the screening queue', () => {
    /** Every taken answer shows the next record at once, as the queue does. */
    function queue() {
      let record = 1;
      const {result, rerender} = renderHook(
        ({subject}) => useAnswerGuard(subject, {sameKeyMs: 0, burstMs: 250}),
        {initialProps: {subject: 'record-1'}},
      );
      vi.advanceTimersByTime(1000);
      const press = (key: string) => {
        const taken = result.current(key);
        if (taken) rerender({subject: `record-${++record}`});
        return taken;
      };
      /** Presses one key at each time, counted from the first press. */
      const pressAt = (key: string, times: number[]) =>
        times.map((time, i) => {
          vi.advanceTimersByTime(time - (times[i - 1] ?? 0));
          return press(key);
        });
      return {press, pressAt};
    }

    it('the same key every 400 ms is always taken', () => {
      const times = Array.from({length: 20}, (_, i) => i * 400);
      expect(queue().pressAt('i', times)).toEqual(times.map(() => true));
    });

    it('five presses 150 ms apart are one answer', () => {
      expect(queue().pressAt('i', [0, 150, 300, 450, 600])).toEqual([true, false, false, false, false]);
    });

    it('presses at 0, 180 and 360 ms are one answer', () => {
      expect(queue().pressAt('i', [0, 180, 360])).toEqual([true, false, false]);
    });

    it('a refused press does not start the wait again', () => {
      const {press} = queue();
      expect(press('i')).toBe(true);
      vi.advanceTimersByTime(340);
      expect(press('e')).toBe(false);
      vi.advanceTimersByTime(20);
      expect(press('m')).toBe(true);
    });

    it.each([
      [249, false],
      [251, true],
    ])('%i ms after a key on the same record, the same key is allowed: %s', (ms, allowed) => {
      const {result} = renderHook(() => useAnswerGuard('record-1', {sameKeyMs: 0, burstMs: 250}));
      vi.advanceTimersByTime(1000);
      expect(result.current('i')).toBe(true);
      vi.advanceTimersByTime(ms);
      expect(result.current('i')).toBe(allowed);
    });
  });
});
