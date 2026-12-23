/**
 * Sign-out for the user menu and `⌘⇧Q`: one path. It waits for the leave
 * guard's answer before the session ends, and a failure is said, not lost.
 * `AuthContext.signOut` navigates to `/auth` itself and rejects when the
 * sign-out failed.
 */
import {useCallback} from 'react';
import {toast} from 'sonner';
import {useAuth} from '@/contexts/AuthContext';
import {useGuardedAction} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';

export function useSignOut(): () => void {
  const {signOut} = useAuth();
  const guardedAction = useGuardedAction();

  return useCallback(
    () =>
      guardedAction(() => {
        signOut().catch(() => toast.error(t('layout', 'signOutFailed')));
      }),
    [guardedAction, signOut],
  );
}
