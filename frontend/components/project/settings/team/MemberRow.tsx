import {useState} from 'react';
import {Check, Edit2, Trash2, X} from 'lucide-react';
import {toast} from 'sonner';

import {ConfirmAction} from '@/components/patterns/ConfirmAction';
import {IconButton} from '@/components/patterns/IconButton';
import {Badge} from '@/components/ui/badge';
import {useRemoveMember, useUpdateMemberRole} from '@/hooks/project/useProjectTeam';
import {t} from '@/lib/copy';
import {memberName, teamErrorMessage} from '@/lib/project/team';
import {fill} from '@/lib/reporting/fill';
import type {ProjectMemberRow} from '@/services/projectTeamService';
import {MEMBER_ROLES, type MemberRole} from '@/types/project';

import {RoleSelect} from './RoleSelect';

interface MemberRowProps {
  projectId: string;
  member: ProjectMemberRow;
  isMe: boolean;
  isOnlyManager: boolean;
  /** The viewer is a manager. */
  canChange: boolean;
  onRemoved: () => void;
}

export function MemberRow({projectId, member, isMe, isOnlyManager, canChange, onRemoved}: MemberRowProps) {
  const [editing, setEditing] = useState<MemberRole | null>(null);
  const update = useUpdateMemberRole(projectId);
  const remove = useRemoveMember(projectId);
  const name = memberName(member);
  const named = (key: 'teamEditRole' | 'teamSaveRole' | 'teamRoleOf' | 'teamRemove' | 'teamRemoveTitle' | 'teamRemoved') =>
    fill(t('project', key), {name});

  const save = () => {
    if (editing === null || update.isPending) return;
    if (editing === member.role) {
      setEditing(null);
      return;
    }
    update.mutate(
      {memberId: member.id, role: editing},
      {
        onSuccess: () => {
          toast.success(fill(t('project', 'teamRoleChanged'), {name, role: MEMBER_ROLES[editing].label}));
          setEditing(null);
        },
        onError: (error) => toast.error(teamErrorMessage(error)),
      },
    );
  };

  const onRemove = () =>
    remove.mutate(member.id, {
      onSuccess: () => {
        toast.success(named('teamRemoved'));
        onRemoved();
      },
      onError: (error) => toast.error(teamErrorMessage(error)),
    });

  return (
    <li className="group flex items-center justify-between gap-3 rounded-md px-2 py-1 hover:bg-muted/60">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10">
          {member.user_avatar_url ? (
            <img
              src={member.user_avatar_url}
              alt={member.user_full_name ?? t('project', 'teamAvatarFallback')}
              className="h-full w-full object-cover"
            />
          ) : (
            <span aria-hidden="true" className="text-[12px] font-medium text-primary">
              {name.charAt(0).toUpperCase()}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium leading-tight">
            {name}
            {isMe && <span className="font-normal text-muted-foreground"> {t('project', 'teamYou')}</span>}
          </p>
          <p className="truncate text-[12px] text-muted-foreground">{member.user_email}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {canChange && editing !== null ? (
          <>
            <RoleSelect value={editing} label={named('teamRoleOf')} onChange={setEditing} />
            <IconButton
              label={named('teamSaveRole')}
              className="text-success"
              onClick={save}
              icon={<Check strokeWidth={1.5} />}
            />
            <IconButton
              label={t('project', 'teamCancelEdit')}
              onClick={() => setEditing(null)}
              icon={<X strokeWidth={1.5} />}
            />
          </>
        ) : (
          <>
            <Badge variant={MEMBER_ROLES[member.role].variant} className="text-[11px]">
              {MEMBER_ROLES[member.role].label}
            </Badge>
            {canChange && (
              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:gap-2">
                <IconButton
                  label={named('teamEditRole')}
                  disabled={isOnlyManager}
                  tooltip={isOnlyManager ? t('project', 'teamLastManager') : undefined}
                  onClick={() => setEditing(member.role)}
                  icon={<Edit2 strokeWidth={1.5} />}
                />
                {/* A manager leaves below, where it says what leaving means. */}
                {!isMe && (
                  <ConfirmAction
                    trigger={
                      <IconButton label={named('teamRemove')} tooltip={false} icon={<Trash2 strokeWidth={1.5} />} />
                    }
                    title={named('teamRemoveTitle')}
                    about={t('project', 'teamRemoveAbout')}
                    confirmLabel={t('project', 'teamRemoveConfirm')}
                    onConfirm={onRemove}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </li>
  );
}
