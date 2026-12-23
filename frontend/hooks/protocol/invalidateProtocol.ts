import type {QueryClient} from '@tanstack/react-query';

import {projectsListKey} from '@/hooks/useProjectsQuery';
import {runsKeys} from '@/hooks/runs/types';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {invalidateScreening} from '@/lib/query-keys/screening';

/**
 * Every read a protocol write touches: the history, runs (their pinned review question drifts),
 * the screening reads (the Overview and the scope), and the project list. The page's own read is
 * not here: a save answers with it. Never `projectKeys.all`, which would refetch every project read.
 */
export function invalidateProtocol(
  queryClient: QueryClient,
  projectId: string,
  userId: string | undefined,
): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({queryKey: protocolKeys.versions(projectId)}),
    queryClient.invalidateQueries({queryKey: runsKeys.all}),
    invalidateScreening(queryClient, projectId),
    userId ? queryClient.invalidateQueries({queryKey: projectsListKey(userId)}) : undefined,
  ]);
}
