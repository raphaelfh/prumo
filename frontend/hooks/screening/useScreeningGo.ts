/** Goes to another address of Screening. The record, queue and filter of the one it leaves are dropped. */
import {useSearchParams} from 'react-router';

import {PLACE_PARAMS} from '@/lib/screening/place';

interface GoOptions {
  replace?: boolean;
  state?: unknown;
}

export function useScreeningGo() {
  const [, setSearchParams] = useSearchParams();
  return (view: string, place: Record<string, string> = {}, options?: GoOptions) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      PLACE_PARAMS.forEach((name) => next.delete(name));
      next.set('screeningTab', view);
      Object.entries(place).forEach(([name, value]) => next.set(name, value));
      return next;
    }, options);
}
