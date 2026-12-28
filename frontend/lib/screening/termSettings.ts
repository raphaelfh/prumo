/** Whether a person sees key terms underlined, remembered in this browser for each account. */
import {useSyncExternalStore} from 'react';

const marksKey = (userId: string) => `prumo:key-term-marks:${userId}`;
const listeners = new Set<() => void>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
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

const marksShown = (userId: string) => read(marksKey(userId)) !== 'off';

export function useMarksShown(userId: string): boolean {
  return useSyncExternalStore(subscribe, () => marksShown(userId));
}

export function toggleMarks(userId: string): void {
  write(marksKey(userId), marksShown(userId) ? 'off' : null);
}
