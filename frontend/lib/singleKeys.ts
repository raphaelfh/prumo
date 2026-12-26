/**
 * Whether keys pressed without ⌘ or Ctrl run anything (WCAG 2.1.4). Off is
 * remembered in this browser, not per account: it follows the keyboard or
 * speech tool in use there. Enter, Esc, arrows and mod keys never stop.
 */
import {useSyncExternalStore} from 'react';

const STORAGE_KEY = 'prumo:single-keys';
const listeners = new Set<() => void>();

/** Read at every key press, so a switch works at once. */
export function singleKeysOn(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSingleKeys(on: boolean): void {
  try {
    if (on) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, 'off');
  } catch {
    /* ignore */
  }
  listeners.forEach((listener) => listener());
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // Another tab of this browser.
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function useSingleKeys(): boolean {
  return useSyncExternalStore(subscribe, singleKeysOn);
}

/** A key that types one character, pressed without a modifier other than Shift. */
export function isSingleKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  return e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey;
}

/** Whether a hint with these keys still says the truth: no while single keys are off and every key is one. */
export function useKeysWork(keys: readonly string[]): boolean {
  const on = useSingleKeys();
  return on || !keys.every((key) => /^[\x21-\x7e]$/.test(key));
}
