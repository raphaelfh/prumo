/**
 * A cell of the grid while somebody types in it. Leaving the cell saves what it holds; leaving the page,
 * with Back or a reload, asks first, and the question on screen is not a way of leaving the cell.
 */
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

export function useTypedCell(typed: boolean, commit: () => void): {onBlur: () => void} {
  useLeaveGuard(typed, () => false);
  return {
    onBlur: () => {
      if (useLeaveGuardStore.getState().waiting === null) commit();
    },
  };
}
