import {act, renderHook} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {isSingleKey, setSingleKeys, singleKeysOn, useSingleKeys} from '@/lib/singleKeys';

const press = (key: string, modifiers: KeyboardEventInit = {}) => new KeyboardEvent('keydown', {key, ...modifiers});

describe('singleKeys', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is on until it is turned off, and stores only the off', () => {
    expect(singleKeysOn()).toBe(true);
    setSingleKeys(false);
    expect(singleKeysOn()).toBe(false);
    expect(localStorage.getItem('prumo:single-keys')).toBe('off');
    setSingleKeys(true);
    expect(singleKeysOn()).toBe(true);
    expect(localStorage.getItem('prumo:single-keys')).toBeNull();
  });

  it('tells every reader at once', () => {
    const readers = [renderHook(() => useSingleKeys()), renderHook(() => useSingleKeys())];
    act(() => setSingleKeys(false));
    expect(readers.map(({result}) => result.current)).toEqual([false, false]);
    act(() => setSingleKeys(true));
    expect(readers.map(({result}) => result.current)).toEqual([true, true]);
  });

  it('follows a change made in another tab', () => {
    const {result} = renderHook(() => useSingleKeys());
    localStorage.setItem('prumo:single-keys', 'off');
    act(() => void window.dispatchEvent(new StorageEvent('storage', {key: 'prumo:single-keys'})));
    expect(result.current).toBe(false);
  });

  it('stays on where the browser refuses storage', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => setSingleKeys(false)).not.toThrow();
    expect(singleKeysOn()).toBe(true);
  });

  it.each(['e', 'E', '1', '?', '['])('%s is a single key', (key) => {
    expect(isSingleKey(press(key))).toBe(true);
  });

  it.each(['Enter', 'Escape', 'ArrowDown', 'Shift', ' '])('"%s" is not', (key) => {
    expect(isSingleKey(press(key))).toBe(false);
  });

  it('a letter with a modifier is not', () => {
    expect(isSingleKey(press('b', {metaKey: true}))).toBe(false);
    expect(isSingleKey(press('b', {ctrlKey: true}))).toBe(false);
    expect(isSingleKey(press('b', {altKey: true}))).toBe(false);
  });
});
