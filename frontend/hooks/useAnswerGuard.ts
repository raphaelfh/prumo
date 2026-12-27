/**
 * Keeps a fast double press from answering something nobody has read: after
 * `subject` changes, answers are refused for a moment, and the same key is not
 * taken twice in a row (screening rethink spec, 3.3). Without a subject nothing
 * is on screen, so every answer is refused.
 */
import {useCallback, useLayoutEffect, useRef} from 'react';

const QUIET_AFTER_SUBJECT_MS = 350;

interface AnswerGuardOptions {
  /** After a key was taken, the same key is refused for this long. */
  sameKeyMs?: number;
  /** After a key was pressed, taken or refused, the same key is refused for this long: a burst is one answer. */
  burstMs?: number;
}

/** `allow(key)` is for event handlers: it reads the clock, and a `true` counts the key as taken. */
export function useAnswerGuard(
  subject: unknown,
  {sameKeyMs = 600, burstMs = 0}: AnswerGuardOptions = {},
): (key: string) => boolean {
  const shownAtRef = useRef(Infinity);
  const takenAtRef = useRef(new Map<string, number>());
  const pressedAtRef = useRef(new Map<string, number>());

  // A layout effect: no key is handled between the paint of a new subject and this.
  useLayoutEffect(() => {
    shownAtRef.current = subject == null ? Infinity : performance.now();
  }, [subject]);

  return useCallback(
    (key: string) => {
      const now = performance.now();
      const since = (at: Map<string, number>) => now - (at.get(key) ?? -Infinity);
      const inBurst = since(pressedAtRef.current) < burstMs;
      pressedAtRef.current.set(key, now);
      if (now - shownAtRef.current < QUIET_AFTER_SUBJECT_MS) return false;
      if (inBurst || since(takenAtRef.current) < sameKeyMs) return false;
      takenAtRef.current.set(key, now);
      return true;
    },
    [sameKeyMs, burstMs],
  );
}
