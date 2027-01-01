/**
 * The team of a project. A manager invites, changes roles and removes; everybody else reads the
 * list and may leave. The viewer's own row decides which: the list follows every change of it.
 */
import {Fragment, useRef} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {SettingsGroup, SettingsPage} from '@/components/settings';
import {Badge} from '@/components/ui/badge';
import {Skeleton} from '@/components/ui/skeleton';
import {useAuth} from '@/contexts/AuthContext';
import {useProjectMembers} from '@/hooks/hitl/useProjectMembers';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {isManagerRole, MEMBER_ROLES} from '@/types/project';

import {Invitations} from './team/Invitations';
import {LeaveProject} from './team/LeaveProject';
import {MemberRow} from './team/MemberRow';
import {ROLES} from './team/RoleSelect';

export function TeamMembersSection({projectId}: {projectId: string}) {
  const {user} = useAuth();
  const {data: members, isPending, refetch} = useProjectMembers(projectId);
  const listRef = useRef<HTMLUListElement>(null);

  if (isPending) {
    return (
      <div role="status" aria-label={t('project', 'teamMembersLoading')} className="max-w-3xl space-y-3">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-9 w-full" />
        ))}
      </div>
    );
  }
  if (!members) return <ErrorState message={t('project', 'teamMembersLoadError')} onRetry={() => void refetch()} />;

  const me = members.find(({user_id}) => user_id === user?.id);
  const isManager = isManagerRole(me?.role);
  const managers = members.filter(({role}) => isManagerRole(role)).length;
  const isOnlyManager = isManager && managers === 1;

  return (
    <SettingsPage>
      {isManager && <Invitations projectId={projectId} />}

      <SettingsGroup title={t('project', 'teamCardMembersTitle')}>
        {!isManager && <p className="mb-1 text-[13px] text-muted-foreground">{t('project', 'teamOnlyManagers')}</p>}
        <ul ref={listRef} className="space-y-0.5 outline-hidden">
          {members.map((member) => (
            <MemberRow
              key={member.id}
              projectId={projectId}
              member={member}
              isMe={member === me}
              isOnlyManager={isManagerRole(member.role) && managers === 1}
              canChange={isManager}
              onRemoved={() => focusableUntilBlur(listRef.current)?.focus()}
            />
          ))}
        </ul>
      </SettingsGroup>

      <SettingsGroup title={t('project', 'teamCardRolesTitle')}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 px-2 text-[13px]">
          {ROLES.map((role) => (
            <Fragment key={role}>
              <dt>
                <Badge variant={MEMBER_ROLES[role].variant} className="text-[11px]">
                  {MEMBER_ROLES[role].label}
                </Badge>
              </dt>
              <dd className="text-muted-foreground">{MEMBER_ROLES[role].description}</dd>
            </Fragment>
          ))}
        </dl>
      </SettingsGroup>

      {me && <LeaveProject projectId={projectId} isOnlyManager={isOnlyManager} />}
    </SettingsPage>
  );
}
