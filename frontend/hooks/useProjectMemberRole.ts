/**
 * Hook to get the user's role in the project (project_members).
 * Used to condition UI (e.g. show Configuration tab only for managers).
 * One cache entry for every place that asks, so all of them follow a change of it (`useProjectTeam`).
 */

import {useQuery} from '@tanstack/react-query';

import {useAuth} from '@/contexts/AuthContext';
import {projectKeys} from '@/lib/query-keys';
import {getProjectMemberRole} from '@/services/projectSettingsService';
import type {ProjectMemberRole} from '@/types/extraction';
import {isManagerRole} from '@/types/project';

export interface UseProjectMemberRoleReturn {
    /** Null while it is first read, for somebody who is not a member, and when that read failed. */
    role: ProjectMemberRole | null;
    isManager: boolean;
    loading: boolean;
    reload: () => Promise<unknown>;
}

export function useProjectMemberRole(projectId: string): UseProjectMemberRoleReturn {
    const {user} = useAuth();
    const userId = user?.id ?? '';
    const {data: role = null, isLoading, refetch} = useQuery<ProjectMemberRole | null>({
        queryKey: projectKeys.memberRole(projectId, userId),
        enabled: Boolean(projectId && userId),
        // Another manager can change it: each place that opens asks again, and shows what is known meanwhile.
        staleTime: 0,
        queryFn: async () => {
            const result = await getProjectMemberRole(projectId, userId);
            if (!result.ok) throw result.error;
            return result.data;
        },
    });

    return {role, isManager: isManagerRole(role), loading: isLoading, reload: refetch};
}
