/** Whether some box inside a part that folds holds a text that cannot be saved yet, told further up as well. */
import {useCallback, useState} from 'react';

import type {OnUnfinished} from '@/hooks/search/useUnfinished';

export function useUnfinishedInside(onUnfinished: OnUnfinished): {unfinished: boolean; onUnfinished: OnUnfinished} {
  const [count, setCount] = useState(0);
  // Stable, as `useUnfinished` asks: its effect hears every new one.
  const hear = useCallback<OnUnfinished>(
    (change) => {
      setCount((now) => now + change);
      onUnfinished(change);
    },
    [onUnfinished],
  );
  return {unfinished: count > 0, onUnfinished: hear};
}
