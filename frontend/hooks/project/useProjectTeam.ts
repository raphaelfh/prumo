/**
 * Who is in a project and who is invited. Every write, a refused one too, reads the team again:
 * a refusal means that it moved on the server. Who can review decides what screening offers, so
 * its reads follow a change of the members.
 */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {useAuth} from '@/contexts/AuthContext';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import type {ErrorResult} from '@/lib/error-utils';
import {projectKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import {
  cancelInvitation,
  fetchInvitations,
  invite,
  leaveProject,
  removeProjectMember,
  updateMemberRole,
  type Invitation,
  type InvitationDraft,
} from '@/services/projectTeamService';
import type {MemberRole} from '@/types/project';

async function unwrap<T>(request: Promise<ErrorResult<T>>): Promise<T> {
  const result = await request;
  if (!result.ok) throw result.error;
  return result.data;
}

/** For managers: the endpoint refuses everybody else. */
export function useInvitations(projectId: string, isEnabled: boolean) {
  return useQuery<Invitation[]>({
    queryKey: projectKeys.invitations(projectId),
    enabled: isEnabled,
    // The answer comes from somebody else's browser.
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    queryFn: () => unwrap(fetchInvitations(projectId)),
  });
}

/** The list has the new or renewed invitation at once. */
export function useInvite(projectId: string) {
  const queryClient = useQueryClient();
  const queryKey = projectKeys.invitations(projectId);
  return useMutation<Invitation, Error, InvitationDraft>({
    mutationFn: (body) => unwrap(invite(projectId, body)),
    onSuccess: (made) =>
      queryClient.setQueryData<Invitation[]>(queryKey, (list = []) =>
        list.some(({id}) => id === made.id) ? list.map((one) => (one.id === made.id ? made : one)) : [...list, made],
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({queryKey});
      void queryClient.invalidateQueries({queryKey: projectKeys.members(projectId)});
    },
  });
}

export function useCancelInvitation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (invitationId: string) => unwrap(cancelInvitation(projectId, invitationId)),
    onSettled: () => {
      void queryClient.invalidateQueries({queryKey: projectKeys.invitations(projectId)});
      void queryClient.invalidateQueries({queryKey: projectKeys.members(projectId)});
    },
  });
}

function useTeamMutation<Variables>(projectId: string, mutationFn: (variables: Variables) => Promise<unknown>) {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const userId = user?.id ?? '';
  return useMutation<unknown, Error, Variables>({
    mutationFn,
    onSettled: () => {
      // The caller's own role stands under this key, and in their list of projects: the change may be of it.
      void queryClient.invalidateQueries({queryKey: projectKeys.members(projectId)});
      void queryClient.invalidateQueries({queryKey: projectsListKey(userId)});
      // An invitation ends with the manager who sent it.
      void queryClient.invalidateQueries({queryKey: projectKeys.invitations(projectId)});
      void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
    },
  });
}

export function useUpdateMemberRole(projectId: string) {
  return useTeamMutation(projectId, ({memberId, role}: {memberId: string; role: MemberRole}) =>
    unwrap(updateMemberRole(projectId, memberId, role)),
  );
}

export function useRemoveMember(projectId: string) {
  return useTeamMutation(projectId, (memberId: string) => unwrap(removeProjectMember(projectId, memberId)));
}

/** Who leaves cannot read the project any more: only the list of projects is read again. */
export function useLeaveProject(projectId: string) {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const userId = user?.id ?? '';
  return useMutation<unknown, Error, void>({
    mutationFn: () => unwrap(leaveProject(projectId)),
    // Not awaited: the page goes away at once.
    onSuccess: () => void queryClient.invalidateQueries({queryKey: projectsListKey(userId)}),
    onError: () => void queryClient.invalidateQueries({queryKey: projectKeys.members(projectId)}),
  });
}
