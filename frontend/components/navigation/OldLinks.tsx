/** Sends an address of before to its new one, above the shell: nothing below ever sees the old one. */
import {Navigate, Outlet, useLocation, useMatch} from 'react-router';

import {oldStrategyLink} from '@/lib/protocol/view';

export function OldLinks() {
  const {pathname, search, hash, state} = useLocation();
  const atProject = useMatch('/projects/:projectId') !== null;
  const next = atProject ? oldStrategyLink(new URLSearchParams(search)) : null;
  return next ? <Navigate replace state={state} to={{pathname, search: next.toString(), hash}} /> : <Outlet />;
}
