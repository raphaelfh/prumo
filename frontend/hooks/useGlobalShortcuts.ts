/**
 * App-wide shortcuts that work on any page: ⌘, (settings), ⌘⇧Q (sign out).
 * ⌘Q is intercepted by browsers on macOS, so we use ⌘⇧Q.
 */
import {useNavigate} from 'react-router';
import {useKeyboardShortcuts, type Binding} from './useKeyboardShortcuts';
import {useGuardedAction, useGuardedNavigate} from './useLeaveGuard';
import {useAuth} from '@/contexts/AuthContext';

export function useGlobalShortcuts(): void {
  const navigate = useGuardedNavigate();
  const plainNavigate = useNavigate();
  const guardedAction = useGuardedAction();
  const {signOut} = useAuth();

  const bindings: Binding[] = [
    {type: 'chord', key: ',', mod: true, handler: () => navigate('/settings'), allowInInputs: true},
    {
      type: 'chord',
      key: 'q',
      mod: true,
      shift: true,
      // The whole action waits for the answer: the session must not end before it.
      handler: () =>
        guardedAction(() => {
          void (async () => {
            await signOut();
            plainNavigate('/auth');
          })();
        }),
      allowInInputs: true,
    },
  ];

  useKeyboardShortcuts({bindings, enabled: true});
}
