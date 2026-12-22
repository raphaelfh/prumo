import {useEffect} from 'react';

import {useAnyStartText} from '@/stores/protocolStartText';

/**
 * Arms the browser's own question for a closing or reloading tab while any project holds text typed
 * in a protocol start box. Mounted once above every route, so it covers the full-screen pages too.
 * Sign-out asks through the leave guard, which reads the same store; moving inside the app never asks.
 */
export function StartTextGuard(): null {
  const held = useAnyStartText();
  useEffect(() => {
    if (!held) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [held]);
  return null;
}
