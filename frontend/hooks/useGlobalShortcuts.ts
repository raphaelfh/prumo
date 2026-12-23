/**
 * App-wide shortcuts that work on any page: ⌘, (settings), ⌘⇧Q (sign out).
 * ⌘Q is intercepted by browsers on macOS, so we use ⌘⇧Q.
 */
import {useKeyboardShortcuts, type Binding} from './useKeyboardShortcuts';
import {useGuardedNavigate} from './useLeaveGuard';
import {useSignOut} from './useSignOut';

export function useGlobalShortcuts(): void {
  const navigate = useGuardedNavigate();
  const signOut = useSignOut();

  const bindings: Binding[] = [
    {type: 'chord', key: ',', mod: true, handler: () => navigate('/settings'), allowInInputs: true},
    {
      type: 'chord',
      key: 'q',
      mod: true,
      shift: true,
      handler: signOut,
      allowInInputs: true,
    },
  ];

  useKeyboardShortcuts({bindings, enabled: true});
}
