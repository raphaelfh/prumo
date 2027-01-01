/** The projects the person is invited to, above their own: what each is, the role it gives, and the answer. */
import {useRef} from 'react';
import {useNavigate} from 'react-router';
import {toast} from 'sonner';

import {ConfirmAction} from '@/components/patterns/ConfirmAction';
import {Button} from '@/components/ui/button';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useAcceptInvitation, useDeclineInvitation, useMyInvitations} from '@/hooks/project/useMyInvitations';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {invitationErrorMessage} from '@/lib/project/team';
import {fill} from '@/lib/reporting/fill';
import {cn} from '@/lib/utils';
import type {MyInvitation} from '@/services/projectTeamService';
import {MEMBER_ROLES} from '@/types/project';

/** A name alone could be anybody's: the address says who it is. */
function inviter({invited_by_name: name, invited_by_email: email}: MyInvitation): string {
  if (name && email) return `${name} (${email})`;
  return name ?? email ?? t('invitations', 'someone');
}

/** `className`: the page's gutter. */
export function MyInvitations({className}: {className: string}) {
  const navigate = useNavigate();
  const sectionRef = useRef<HTMLElement>(null);
  const {data: invitations = [], isError, refetch} = useMyInvitations();
  const accept = useAcceptInvitation();
  const decline = useDeclineInvitation();
  const isBusy = accept.isPending || decline.isPending;

  const onAccept = ({id, project_name: project}: MyInvitation) =>
    accept.mutate(id, {
      onSuccess: (projectId) => {
        toast.success(fill(t('invitations', 'joined'), {project}));
        void navigate(`/projects/${projectId}?tab=overview`);
      },
      onError: (error) => toast.error(invitationErrorMessage(error)),
    });

  const onDecline = ({id, project_name: project}: MyInvitation) =>
    decline.mutate(id, {
      onSuccess: () => {
        toast.success(fill(t('invitations', 'declinedToast'), {project}));
        focusableUntilBlur(sectionRef.current)?.focus();
      },
      onError: (error) => toast.error(invitationErrorMessage(error)),
    });

  if (invitations.length === 0) {
    if (!isError) return null;
    return (
      <div className={cn('flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 py-2', className)}>
        <p className="text-[13px] text-destructive">{t('invitations', 'mineError')}</p>
        <Button type="button" variant="outline" size="xs" onClick={() => void refetch()}>
          {t('invitations', 'tryAgain')}
        </Button>
      </div>
    );
  }

  return (
    <section
      ref={sectionRef}
      aria-label={t('invitations', 'mineTitle')}
      className={cn('border-b border-border/40 bg-muted/30 py-3 outline-hidden', className)}
    >
      <h2 className={SECTION_HEADING}>{t('invitations', 'mineTitle')}</h2>
      <ul className="divide-y divide-border/40">
        {invitations.map((invitation) => {
          const {label, description} = MEMBER_ROLES[invitation.role];
          const project = invitation.project_name;
          return (
            <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-[13px] font-medium break-words text-foreground">{project}</p>
                <p className="text-[13px] break-words text-muted-foreground">
                  {fill(t('invitations', 'mineAbout'), {
                    who: inviter(invitation),
                    role: label,
                    about: description.charAt(0).toLowerCase() + description.slice(1),
                  })}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <ConfirmAction
                  trigger={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      aria-label={fill(t('invitations', 'declineFor'), {project})}
                    >
                      {t('invitations', 'decline')}
                    </Button>
                  }
                  title={fill(t('invitations', 'declineTitle'), {project})}
                  about={t('invitations', 'declineAbout')}
                  confirmLabel={t('invitations', 'decline')}
                  cancelLabel={t('invitations', 'keep')}
                  onConfirm={() => onDecline(invitation)}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={isBusy}
                  aria-label={fill(t('invitations', 'acceptFor'), {project})}
                  onClick={() => onAccept(invitation)}
                >
                  {t('invitations', 'accept')}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
