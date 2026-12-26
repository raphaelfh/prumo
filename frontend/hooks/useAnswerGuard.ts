/**
 * Keeps a fast double press from answering something nobody has read: after
 * `subject` changes, answers are refused for a moment, and the same key is not
 * taken twice in a row (screening rethink spec, 3.3).
 */
import {useCallback, useLayoutEffect, useRef} from 'react';

const QUIET_AFTER_SUBJECT_MS = 350;
const SAME_KEY_MS = 600;

/** `allow(key)` is for event handlers: it reads the clock, and a `true` counts the key as taken. */
export function useAnswerGuard(subject: unknown): (key: string) => boolean {
  const shownAtRef = useRef(0);
  const takenAtRef = useRef(new Map<string, number>());

  // A layout effect: no key is handled between the paint of a new subject and this.
  useLayoutEffect(() => {
    shownAtRef.current = performance.now();
  }, [subject]);

  return useCallback((key: string) => {
    const now = performance.now();
    if (now - shownAtRef.current < QUIET_AFTER_SUBJECT_MS) return false;
    const takenAt = takenAtRef.current.get(key);
    if (takenAt !== undefined && now - takenAt < SAME_KEY_MS) return false;
    takenAtRef.current.set(key, now);
    return true;
  }, []);
}
