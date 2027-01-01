/** The projects the signed-in person is invited to, and their answer. */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {useAuth} from '@/contexts/AuthContext';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {meKeys} from '@/lib/query-keys';
import {
  acceptInvitation,
  declineInvitation,
  fetchMyInvitations,
  type MyInvitation,
} from '@/services/projectTeamService';

export function useMyInvitations() {
  const {user} = useAuth();
  return useQuery<MyInvitation[]>({
    queryKey: meKeys.invitations(),
    enabled: Boolean(user),
    // Somebody who waits comes back to this page: the invitation must be there then.
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    queryFn: async () => {
      const result = await fetchMyInvitations();
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** Resolves to the id of the project, once the list of projects has it. */
export function useAcceptInvitation() {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const userId = user?.id ?? '';
  return useMutation<string, Error, string>({
    mutationFn: async (id) => {
      const result = await acceptInvitation(id);
      if (!result.ok) throw result.error;
      return result.data.project_id;
    },
    // After a failure too: the answer may be what was lost, and then the person is in.
    onSettled: (_projectId, error) => {
      void queryClient.invalidateQueries({queryKey: meKeys.invitations()});
      const listed = queryClient.invalidateQueries({queryKey: projectsListKey(userId)});
      return error ? undefined : listed;
    },
  });
}

export function useDeclineInvitation() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: async (id) => {
      const result = await declineInvitation(id);
      if (!result.ok) throw result.error;
    },
    onSettled: () => void queryClient.invalidateQueries({queryKey: meKeys.invitations()}),
  });
}
