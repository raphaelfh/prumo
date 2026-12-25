/**
 * Says whether a key press is one to ignore: a held key, or one in the first
 * moments after the record appeared, when it was meant for the record before.
 * Call it from the component that mounts with the record.
 */
import {useState} from 'react';

const SETTLE_MS = 350;

export function useKeyGuard() {
  const [shownAt] = useState(() => Date.now());
  return (event: {repeat: boolean}) => event.repeat || Date.now() - shownAt < SETTLE_MS;
}
