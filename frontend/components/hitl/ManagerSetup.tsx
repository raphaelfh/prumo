/**
 * What only a manager may set up, by role: the setup for a manager, `others`
 * for everybody else. A role not read yet shows neither, and one that could
 * not be read offers to read it again: guessing either way tells somebody
 * the wrong thing about what they may do.
 */
import type {ReactNode} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import type {UseProjectMemberRoleReturn} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {ListSkeleton} from './ListSkeleton';

export function ManagerSetup({member, others, children}: {
  member: UseProjectMemberRoleReturn;
  others: ReactNode;
  children: ReactNode;
}) {
  if (member.role === null) {
    return member.loading ? (
      <ListSkeleton testId="member-role-loading" />
    ) : (
      <ErrorState
        title={t('hitl', 'roleErrorTitle')}
        message={t('hitl', 'roleErrorBody')}
        onRetry={() => void member.reload()}
      />
    );
  }
  return member.isManager ? children : others;
}
