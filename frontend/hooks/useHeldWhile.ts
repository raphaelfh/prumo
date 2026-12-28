import {useState} from 'react';

/** `value` as it was when `isHeld` became true, until that ends; else `value` itself. */
export function useHeldWhile<T>(isHeld: boolean, value: T): T {
  const [kept, setKept] = useState<{value: T} | null>(null);
  if (isHeld && kept === null) setKept({value});
  if (!isHeld && kept !== null) setKept(null);
  return isHeld && kept !== null ? kept.value : value;
}
