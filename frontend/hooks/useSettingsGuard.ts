/**
 * The leave guard of what belongs to one section of Configuration: another section unmounts it, so going
 * there asks too.
 */
import {useLocation} from 'react-router';

import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {staysInSection} from '@/lib/projectSection';
import type {SaveOutcome} from '@/stores/leaveGuard';

const sectionOf = (search: string): string | null => new URLSearchParams(search).get('section');

export function useSettingsGuard(unsaved: boolean, save?: () => Promise<SaveOutcome>): void {
  const {pathname, search} = useLocation();
  useLeaveGuard(
    unsaved,
    (to) =>
      staysInSection(to, pathname, 'settings') &&
      sectionOf(new URL(to, window.location.origin).search) === sectionOf(search),
    {save},
  );
}
