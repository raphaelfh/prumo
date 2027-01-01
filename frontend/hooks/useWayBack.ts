/**
 * The way back from a settings page to the work that needed it (an AI key, a Zotero account).
 *
 * Whoever sends a person there puts `useReturnState()` on the link or the navigate; the settings
 * page calls `useShowWayBack()`, which draws it in place of the breadcrumb, and may offer
 * `useWayBack()` again once the thing is done. It lives in the history entry, so a reload keeps it.
 */
import {matchPath, useLocation, useNavigate} from 'react-router';

import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {t} from '@/lib/copy';

interface ReturnState {
  /** An address of this app, as `useLocation` gave it. */
  returnTo: string;
}

const returnAddress = (state: unknown): string | null => (state as Partial<ReturnState> | null)?.returnTo ?? null;

/** For the `state` of a link to a settings page. Sent on from one settings page to another, it stays the first place. */
export function useReturnState(): ReturnState {
  const {pathname, search, state} = useLocation();
  return {returnTo: returnAddress(state) ?? pathname + search};
}

export interface WayBack {
  goBack: () => void;
  /** The project the person came from, when it was one. */
  projectId: string | null;
}

/** Null when nobody sent the person here. */
export function useWayBack(): WayBack | null {
  const {state} = useLocation();
  const navigate = useNavigate();
  const returnTo = returnAddress(state);
  if (returnTo === null) return null;
  const match = matchPath({path: '/projects/:projectId', end: false}, returnTo.split('?')[0]);
  return {goBack: () => navigate(returnTo), projectId: match?.params.projectId ?? null};
}

/** Draws the way back in the top bar while the calling page is on screen. */
export function useShowWayBack(): void {
  const way = useWayBack();
  useSetHeaderBack(way && {label: t('layout', 'backToProject'), onBack: way.goBack});
}
