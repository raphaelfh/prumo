import {useEffect, useRef, useState} from 'react';

/**
 * Whether a form holds something that its last save, or its load, does not. `fingerprint` is the shape that is
 * saved, as one string; the first one seen once the form is `loaded` is the baseline. A text still in its box
 * counts too (`setTyping`): it reaches the fingerprint only when the person leaves the box. So do files that
 * wait to be sent (`hasFiles`).
 */
export function useFormDirty(
  fingerprint: string,
  loaded: boolean,
  hasFiles: boolean,
  onDirtyChange?: (dirty: boolean) => void,
) {
  const [baseline, setBaseline] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  if (baseline === null && loaded) setBaseline(fingerprint);
  const known = baseline !== null;
  const dirty = typing || hasFiles || (known && fingerprint !== baseline);

  useEffect(() => {
    if (known) onDirtyChange?.(dirty);
  }, [known, dirty, onDirtyChange]);

  const now = useRef({fingerprint, typing});
  useEffect(() => {
    now.current = {fingerprint, typing};
  }, [fingerprint, typing]);

  /** A save that sent `sent` landed. Answers whether the form holds something newer: it stays open during a save. */
  const settle = (sent: string): boolean => {
    setBaseline(sent);
    return now.current.typing || now.current.fingerprint !== sent;
  };

  return {setTyping, settle};
}
