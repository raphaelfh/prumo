/**
 * A link out of a page that may hold unsaved edits: a plain click asks first, as every exit does
 * (hooks/useLeaveGuard.ts). A click that opens a new tab leaves nothing, and stays the browser's.
 */
import type {MouseEvent} from 'react';
import {createPath, Link, useResolvedPath, type LinkProps} from 'react-router';

import {useGuardedNavigate} from '@/hooks/useLeaveGuard';

interface GuardedLinkProps extends Pick<LinkProps, 'to' | 'state' | 'className' | 'children'> {
  /** Runs when the navigation does, never when the person stays. */
  onLeave?: () => void;
}

export function GuardedLink({to, state, onLeave, ...props}: GuardedLinkProps) {
  const go = useGuardedNavigate();
  const target = createPath(useResolvedPath(to));
  const ask = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(target, {state}, onLeave);
  };
  return <Link {...props} to={to} state={state} onClick={ask} />;
}
