/**
 * The team of a project: its members, the invitations to join it, and the invitations of the
 * signed-in person. Every write is a typed endpoint; the browser role cannot write the table.
 *
 * Exported functions return `ErrorResult<T>` and never throw or toast.
 */
import {apiClient} from '@/integrations/api/client';
import {sendRepeatable} from '@/integrations/api/repeat';
import {supabase} from '@/integrations/supabase/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';
import type {MemberRole} from '@/types/project';

type Schemas = components['schemas'];
export type Invitation = Schemas['InvitationRead'];
export type InvitationDraft = Schemas['InvitationCreate'];
export type MyInvitation = Schemas['MyInvitationRead'];

export interface ProjectMemberRow {
  id: string;
  user_id: string;
  role: MemberRole;
  user_email: string | null;
  user_full_name: string | null;
  user_avatar_url: string | null;
}

/** Every member, through the `get_project_members` RPC. */
export function getProjectMembers(projectId: string): Promise<ErrorResult<ProjectMemberRow[]>> {
  return toResult(async () => {
    const {data, error} = await supabase.rpc('get_project_members', {p_project_id: projectId});
    if (error) throw error;
    return (data as ProjectMemberRow[] | null) ?? [];
  }, 'projectTeamService.getProjectMembers');
}

export function updateMemberRole(
  projectId: string,
  memberId: string,
  role: MemberRole,
): Promise<ErrorResult<Schemas['MemberRoleRead']>> {
  return toResult(
    () => apiClient(`/api/v1/projects/${projectId}/members/${memberId}`, {method: 'PATCH', body: {role}}),
    'projectTeamService.updateMemberRole',
  );
}

export function removeProjectMember(
  projectId: string,
  memberId: string,
): Promise<ErrorResult<Schemas['MemberRemovedRead']>> {
  return toResult(
    () => apiClient(`/api/v1/projects/${projectId}/members/${memberId}`, {method: 'DELETE'}),
    'projectTeamService.removeProjectMember',
  );
}

export function leaveProject(projectId: string): Promise<ErrorResult<Schemas['MemberRemovedRead']>> {
  return toResult(
    () => apiClient(`/api/v1/projects/${projectId}/members/me`, {method: 'DELETE'}),
    'projectTeamService.leaveProject',
  );
}

/** Managers only: every invitation that nobody accepted or cancelled. */
export function fetchInvitations(projectId: string): Promise<ErrorResult<Invitation[]>> {
  return toResult(
    () => apiClient(`/api/v1/projects/${projectId}/invitations`),
    'projectTeamService.fetchInvitations',
  );
}

/** Invites an address; one that already has an invitation gets 14 more days. */
export function invite(projectId: string, body: InvitationDraft): Promise<ErrorResult<Invitation>> {
  return toResult(
    () => sendRepeatable(`/api/v1/projects/${projectId}/invitations`, {method: 'POST', body}),
    'projectTeamService.invite',
  );
}

export function cancelInvitation(
  projectId: string,
  invitationId: string,
): Promise<ErrorResult<Schemas['InvitationCancelledRead']>> {
  return toResult(
    () => sendRepeatable(`/api/v1/projects/${projectId}/invitations/${invitationId}`, {method: 'DELETE'}),
    'projectTeamService.cancelInvitation',
  );
}

/** What the signed-in person can accept now. */
export function fetchMyInvitations(): Promise<ErrorResult<MyInvitation[]>> {
  return toResult(() => apiClient('/api/v1/invitations'), 'projectTeamService.fetchMyInvitations');
}

export function acceptInvitation(id: string): Promise<ErrorResult<Schemas['InvitationAcceptedRead']>> {
  return toResult(
    () => sendRepeatable(`/api/v1/invitations/${id}/accept`, {method: 'POST'}),
    'projectTeamService.acceptInvitation',
  );
}

export function declineInvitation(id: string): Promise<ErrorResult<Schemas['InvitationDeclinedRead']>> {
  return toResult(
    () => sendRepeatable(`/api/v1/invitations/${id}/decline`, {method: 'POST'}),
    'projectTeamService.declineInvitation',
  );
}
