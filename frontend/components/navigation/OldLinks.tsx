/**
 * Sends an address of before to its new one, above the shell: nothing below ever sees the old one. The
 * page under it is unmounted for that render. Nothing in the app links to an old address, so one comes
 * with a new load, or by Back onto an entry that the previous app left in this tab. Then the unsaved
 * edits of an open protocol page are lost: rare, and accepted. The page rendered beside the redirect goes
 * all the same, because the old address names a section that is gone; and `<Routes location>` with the new address
 * makes every navigation below it a `POP`, by which `usePanelGuard` tells Back from the rest.
 */
import {Navigate, Outlet, useLocation, useMatch} from 'react-router';

import {oldSearchLink} from '@/lib/protocol/view';

export function OldLinks() {
  const {pathname, search, hash, state} = useLocation();
  const atProject = useMatch('/projects/:projectId') !== null;
  const next = atProject ? oldSearchLink(new URLSearchParams(search)) : null;
  return next ? <Navigate replace state={state} to={{pathname, search: next.toString(), hash}} /> : <Outlet />;
}
