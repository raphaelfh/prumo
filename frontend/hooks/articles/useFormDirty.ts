import {useEffect, useState} from 'react';

/**
 * Whether a form holds something that its last save, or its load, does not. `fingerprint` is the shape that is
 * saved, as one string; the first one seen once the form is `loaded` is the baseline. A text still in its box
 * counts too (`setTyping`): it reaches the fingerprint only when the person leaves the box.
 */
export function useFormDirty(fingerprint: string, loaded: boolean, onDirtyChange?: (dirty: boolean) => void) {
  const [baseline, setBaseline] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  if (baseline === null && loaded) setBaseline(fingerprint);
  const known = baseline !== null;
  const dirty = typing || (known && fingerprint !== baseline);

  useEffect(() => {
    if (known) onDirtyChange?.(dirty);
  }, [known, dirty, onDirtyChange]);

  return {setTyping, setBaseline};
}
