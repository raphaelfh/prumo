/**
 * Text in a box of the strategy that cannot be saved yet. It lives in that box
 * alone, so leaving the section asks first; nothing else waits for it.
 */
import {useEffect} from 'react';

/** Hears `1` when a box starts to hold such text, and `-1` when it no longer does. Stable between renders. */
export type OnUnfinished = (change: 1 | -1) => void;

export function useUnfinished(unfinished: boolean, onUnfinished: OnUnfinished): void {
  useEffect(() => {
    if (!unfinished) return undefined;
    onUnfinished(1);
    return () => onUnfinished(-1);
  }, [unfinished, onUnfinished]);
}
