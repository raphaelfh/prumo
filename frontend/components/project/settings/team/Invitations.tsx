/**
 * How a manager brings somebody in: an address and a role make an invitation, whose text the
 * manager sends, because prumo sends no email. Below, every invitation nobody accepted yet.
 */
import {useId, useRef, useState, type FormEvent} from 'react';
import {X} from 'lucide-react';
import {toast} from 'sonner';

import {IconButton} from '@/components/patterns/IconButton';
import {SettingsGroup} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {useCancelInvitation, useInvitations, useInvite} from '@/hooks/project/useProjectTeam';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {useProjectsQuery} from '@/hooks/useProjectsQuery';
import {useSettingsGuard} from '@/hooks/useSettingsGuard';
import {isNoConnection} from '@/lib/error-utils';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {formatLocalDate} from '@/lib/format-date';
import {canTryAgain, invitationErrorMessage, invitationText} from '@/lib/project/team';
import {fill} from '@/lib/reporting/fill';
import type {Invitation, InvitationDraft} from '@/services/projectTeamService';
import {MEMBER_ROLES} from '@/types/project';

import {RoleSelect} from './RoleSelect';

/** The invitation that was just made: what to send, and that nobody sent it. */
function ReadyToSend({invitation, text, isNextStep}: {invitation: Invitation; text: string; isNextStep: boolean}) {
  const id = useId();
  const {copied, copy} = useCopyToClipboard();
  return (
    <div className="mt-3 space-y-2">
      <p id={`${id}-about`} className="text-[13px] text-foreground">
        {fill(t('invitations', 'ready'), {email: invitation.email})}
      </p>
      <div>
        <Label htmlFor={`${id}-text`} className="sr-only">
          {t('invitations', 'text')}
        </Label>
        <Textarea id={`${id}-text`} size="sm" readOnly value={text} />
      </div>
      {/* Whoever pressed Create goes on from here, unless they already write to somebody else. */}
      <Button type="button" size="sm" autoFocus={isNextStep} aria-describedby={`${id}-about`} onClick={() => void copy(text)}>
        {copied ? t('invitations', 'copied') : t('invitations', 'copy')}
      </Button>
    </div>
  );
}

function statusText({status, expires_at}: Invitation): string {
  return status === 'waiting'
    ? fill(t('invitations', 'waiting'), {date: formatLocalDate(expires_at)})
    : t('invitations', status);
}

interface InvitationRowProps {
  invitation: Invitation;
  text: string;
  isBusy: boolean;
  onRenew: () => void;
  onRemove: () => void;
}

function InvitationRow({invitation, text, isBusy, onRenew, onRemove}: InvitationRowProps) {
  const {copied, copy} = useCopyToClipboard();
  const {email, role, status} = invitation;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md px-2 py-1 hover:bg-muted/60">
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-[13px] font-medium leading-tight">{email}</p>
        <p className="text-[12px] text-muted-foreground">
          {MEMBER_ROLES[role].label} · {statusText(invitation)}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1 [@media(pointer:coarse)]:gap-2">
        {status === 'waiting' ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={copied ? undefined : fill(t('invitations', 'copyFor'), {email})}
            onClick={() => void copy(text)}
          >
            {copied ? t('invitations', 'copied') : t('invitations', 'copy')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy}
            aria-label={fill(t('invitations', 'renewFor'), {email})}
            onClick={onRenew}
          >
            {t('invitations', 'renew')}
          </Button>
        )}
        <IconButton
          label={fill(t('invitations', 'remove'), {email})}
          icon={<X strokeWidth={1.5} />}
          disabled={isBusy}
          onClick={onRemove}
        />
      </div>
    </li>
  );
}

const NOBODY: InvitationDraft = {email: '', role: 'reviewer'};

/** For managers only. */
export function Invitations({projectId}: {projectId: string}) {
  const emailId = useId();
  const [draft, setDraft] = useState(NOBODY);
  const [readyId, setReadyId] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const {data: projects} = useProjectsQuery();
  const {data: invitations = [], isError, refetch} = useInvitations(projectId, true);
  const send = useInvite(projectId);
  const cancel = useCancelInvitation(projectId);
  useSettingsGuard(draft.email.trim() !== '');

  const projectName = projects?.find(({id}) => id === projectId)?.name ?? '';
  const ready = invitations.find(({id, status}) => id === readyId && status === 'waiting');

  const make = (invited: InvitationDraft) =>
    send.mutate(invited, {
      onSuccess: ({id}) => {
        setReadyId(id);
        // What was typed or chosen for the next person meanwhile stays.
        setDraft((now) => (now.email.trim() === invited.email && now.role === invited.role ? NOBODY : now));
      },
    });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (send.isPending || !draft.email.trim()) return;
    setReadyId(null);
    make({...draft, email: draft.email.trim()});
  };

  const remove = ({id, email: address}: Invitation) =>
    cancel.mutate(id, {
      onSuccess: () => {
        toast.success(fill(t('invitations', 'removed'), {email: address}));
        focusableUntilBlur(formRef.current)?.focus();
      },
      onError: (error) => toast.error(invitationErrorMessage(error)),
    });

  return (
    <>
      <SettingsGroup title={t('invitations', 'formTitle')}>
        <form ref={formRef} onSubmit={onSubmit} className="outline-hidden">
          <p id={`${emailId}-about`} className="mb-2 text-[13px] text-muted-foreground">
            {t('invitations', 'noEmailSent')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={emailId}
              type="email"
              size="sm"
              required
              autoComplete="off"
              aria-label={t('invitations', 'email')}
              aria-describedby={`${emailId}-about`}
              placeholder={t('invitations', 'emailPlaceholder')}
              value={draft.email}
              onChange={(event) => setDraft({...draft, email: event.target.value})}
              className="min-w-[200px] flex-1"
            />
            <RoleSelect value={draft.role} label={t('invitations', 'role')} onChange={(role) => setDraft({...draft, role})} />
            <Button type="submit" size="sm" variant={ready ? 'outline' : 'default'} disabled={send.isPending}>
              {t('invitations', 'create')}
            </Button>
          </div>
        </form>
        {send.isError && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p role="alert" className="min-w-0 text-[13px] break-words text-destructive">
              {/* Without an answer nobody knows whether it was made. */}
              {!isNoConnection(send.error) && fill(t('invitations', 'notMade'), {email: send.variables.email})}
              {(isNoConnection(send.error) || !canTryAgain(send.error)) && ` ${invitationErrorMessage(send.error)}`}
            </p>
            {canTryAgain(send.error) && (
              <Button type="button" variant="outline" size="xs" onClick={() => make(send.variables)}>
                {t('invitations', 'tryAgain')}
              </Button>
            )}
          </div>
        )}
        {ready && <ReadyToSend key={ready.id + ready.expires_at} invitation={ready} text={invitationText(ready, projectName)} isNextStep={draft === NOBODY} />}
      </SettingsGroup>

      {isError && (
        <SettingsGroup title={t('invitations', 'listTitle')}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[13px] text-destructive">{t('invitations', 'listError')}</p>
            <Button type="button" variant="outline" size="xs" onClick={() => void refetch()}>
              {t('invitations', 'tryAgain')}
            </Button>
          </div>
        </SettingsGroup>
      )}
      {invitations.length > 0 && (
        <SettingsGroup title={t('invitations', 'listTitle')}>
          <ul className="space-y-0.5">
            {invitations.map((invitation) => (
              <InvitationRow
                key={invitation.id}
                invitation={invitation}
                text={invitationText(invitation, projectName)}
                isBusy={send.isPending || cancel.isPending}
                onRenew={() => make({email: invitation.email, role: invitation.role})}
                onRemove={() => remove(invitation)}
              />
            ))}
          </ul>
        </SettingsGroup>
      )}
    </>
  );
}
