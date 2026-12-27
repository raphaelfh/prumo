/**
 * Sends an address of before to its new one, above the shell: nothing below ever sees the old one. The
 * page under it is unmounted for that render. Nothing in the app links to an old address, so there is
 * then no work in it to lose: one comes with a new load.
 */
import {Navigate, Outlet, useLocation, useMatch} from 'react-router';

import {oldStrategyLink} from '@/lib/protocol/view';

export function OldLinks() {
  const {pathname, search, hash, state} = useLocation();
  const atProject = useMatch('/projects/:projectId') !== null;
  const next = atProject ? oldStrategyLink(new URLSearchParams(search)) : null;
  return next ? <Navigate replace state={state} to={{pathname, search: next.toString(), hash}} /> : <Outlet />;
}
