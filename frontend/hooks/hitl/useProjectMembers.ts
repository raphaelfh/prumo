/**
 * Every member of a project: the Team page, the arbitrator picker and who waits for whom.
 * One cache entry, so a change of the team reaches them all.
 */
import {useQuery} from '@tanstack/react-query';

import {projectKeys} from '@/lib/query-keys';
import {getProjectMembers, type ProjectMemberRow} from '@/services/projectTeamService';

/** A member, for whoever does not change the membership itself. */
export type ProjectMemberSummary = Omit<ProjectMemberRow, 'id'>;

export function useProjectMembers(projectId: string | null | undefined) {
  return useQuery<ProjectMemberRow[]>({
    queryKey: projectKeys.members(projectId ?? ''),
    queryFn: async () => {
      const result = await getProjectMembers(projectId!);
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: Boolean(projectId),
    staleTime: 30_000,
  });
}
