import {useId} from 'react';
import {useNavigate} from 'react-router';
import {toast} from 'sonner';

import {ConfirmAction} from '@/components/patterns/ConfirmAction';
import {SettingsGroup} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {useLeaveProject} from '@/hooks/project/useProjectTeam';
import {t} from '@/lib/copy';
import {teamErrorMessage} from '@/lib/project/team';

/** Every member may leave, but the only manager: a project keeps one. */
export function LeaveProject({projectId, isOnlyManager}: {projectId: string; isOnlyManager: boolean}) {
  const aboutId = useId();
  const navigate = useNavigate();
  const leave = useLeaveProject(projectId);

  const onConfirm = () =>
    leave.mutate(undefined, {
      onSuccess: () => {
        toast.success(t('project', 'teamLeft'));
        void navigate('/', {replace: true});
      },
      onError: (error) => toast.error(teamErrorMessage(error)),
    });

  const button = (
    <Button type="button" variant="outline" size="sm" disabled={isOnlyManager || leave.isPending} aria-describedby={aboutId}>
      {t('project', 'teamLeave')}
    </Button>
  );
  return (
    <SettingsGroup title={t('project', 'teamLeave')}>
      <p id={aboutId} className="mb-2 text-[13px] text-muted-foreground">
        {t('project', isOnlyManager ? 'teamLeaveOnlyManager' : 'teamLeaveAbout')}
      </p>
      <ConfirmAction
        trigger={button}
        title={t('project', 'teamLeaveTitle')}
        about={t('project', 'teamLeaveAbout')}
        confirmLabel={t('project', 'teamLeave')}
        cancelLabel={t('project', 'teamLeaveCancel')}
        onConfirm={onConfirm}
      />
    </SettingsGroup>
  );
}
