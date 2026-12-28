/**
 * What the page remembers of a person and key terms, in this browser for each account: the lines off,
 * the hint done, and what the last term was added to.
 */
import {useEffect, useSyncExternalStore} from 'react';

const marksKey = (userId: string) => `prumo:key-term-marks:${userId}`;
/** The first records that showed the hint, or `USED`. */
const hintKey = (userId: string) => `prumo:key-term-hint:${userId}`;
const lastTargetKey = (userId: string, projectId: string) => `prumo:key-term-target:${userId}:${projectId}`;
const USED = 'used';
const HINTED_RECORDS = 2;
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

const hintedRecords = (userId: string) => (read(hintKey(userId)) ?? '').split(' ').filter(Boolean);

/** Whether this record still says how to add a term: on the first two, until the first use. */
export function useSelectHint(userId: string, recordId: string | null): boolean {
  const records = useSyncExternalStore(subscribe, () => read(hintKey(userId)) ?? '');
  const seen = records.split(' ').filter(Boolean);
  const isShown =
    recordId !== null && records !== USED && (seen.includes(recordId) || seen.length < HINTED_RECORDS);
  useEffect(() => {
    if (!isShown || hintedRecords(userId).includes(recordId!)) return;
    write(hintKey(userId), [...hintedRecords(userId), recordId].join(' '));
  }, [isShown, userId, recordId]);
  return isShown;
}

export function endSelectHint(userId: string): void {
  write(hintKey(userId), USED);
}

/** `targetValue` of what the last term was added to, if this browser has one. */
export function useLastTarget(userId: string, projectId: string): string | null {
  return useSyncExternalStore(subscribe, () => read(lastTargetKey(userId, projectId)));
}

export function rememberTarget(userId: string, projectId: string, target: string): void {
  write(lastTargetKey(userId, projectId), target);
}
