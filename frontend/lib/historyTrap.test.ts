import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {noteEntry, trapHistory} from './historyTrap';

const arrive = (idx: number) => {
  window.history.replaceState({idx}, '');
  window.dispatchEvent(new PopStateEvent('popstate', {state: {idx}}));
};

let release: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window.history, 'go').mockImplementation(() => {});
  window.history.replaceState({idx: 1}, '');
  noteEntry(true);
  release = trapHistory(() => false);
});
afterEach(() => {
  release();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('a step that was dropped is made again', () => {
  arrive(0);
  expect(window.history.go).toHaveBeenCalledExactlyOnceWith(1);
  vi.advanceTimersByTime(300);
  expect(window.history.go).toHaveBeenCalledTimes(2);
});

it('a step that has landed leaves nothing waiting', () => {
  arrive(0);
  arrive(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(window.history.go).toHaveBeenCalledOnce();
});

it('once nobody asks any more, nothing waits', () => {
  arrive(0);
  release();
  expect(vi.getTimerCount()).toBe(0);
});
