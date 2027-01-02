/** The words of a project's team: what a failed change says, and the invitation a manager sends. */
import {isNoConnection} from '@/lib/error-utils';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {siteOrigin} from '@/lib/siteUrl';
import type {Invitation, ProjectMemberRow} from '@/services/projectTeamService';
import {MEMBER_ROLES} from '@/types/project';

export function memberName(member: ProjectMemberRow): string {
  return member.user_full_name || member.user_email || t('project', 'teamUserFallback');
}

/** A refused role change, removal or leave. */
export function teamErrorMessage(error: Error): string {
  if (error instanceof ApiError) {
    if (error.code === 'LAST_MANAGER') return t('project', 'teamLastManager');
    if (error.status === 403) return t('project', 'teamChangeForbidden');
    if (error.status === 404) return t('project', 'teamMemberGone');
  }
  return t('project', 'teamChangeFailed');
}

/** A refused invitation, acceptance or decline. */
export function invitationErrorMessage(error: Error): string {
  if (isNoConnection(error)) return error.message;
  if (error instanceof ApiError) {
    if (error.code === 'ALREADY_MEMBER') return t('invitations', 'errMember');
    // Missing and somebody else's are one answer: for the person both mean that it is gone.
    if (error.code === 'INVITATION_CLOSED' || error.status === 404) return t('invitations', 'errClosed');
    if (error.status === 429) return t('invitations', 'errTooMany');
    if (error.status === 422) return t('invitations', 'errEmail');
    if (error.status === 403) return t('project', 'teamChangeForbidden');
  }
  return t('invitations', 'errFailed');
}

/** The server did not rule on it: the same request can work now. */
export function canTryAgain(error: Error): boolean {
  return !(error instanceof ApiError) || error.status === 408 || error.status < 400 || error.status >= 500;
}

/** The text the manager sends. It holds no secret: only the named address can accept. */
export function invitationText(invitation: Invitation, projectName: string): string {
  const {label, description} = MEMBER_ROLES[invitation.role];
  return fill(t('invitations', 'message'), {
    project: projectName,
    role: label,
    about: description,
    // Not /auth, which asks even somebody who is signed in to sign in: this sends there who is not.
    address: siteOrigin(),
    email: invitation.email,
    date: formatLocalDate(invitation.expires_at),
  });
}
