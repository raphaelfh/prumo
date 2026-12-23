/** TanStack read and revoke for the viewer's OAuth connections (apps connected to prumo's MCP server). */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {meKeys} from '@/lib/query-keys';
import {
  fetchMyConnections,
  revokeMyConnection,
  type OAuthConnectionRead,
} from '@/services/oauthConnectionsService';

/** `live` reads again on every mount and each time the tab comes back: the answer changes in another tab. */
export function useMyOAuthConnections(options: {enabled?: boolean; live?: boolean} = {}) {
  const {enabled = true, live = false} = options;
  return useQuery({
    queryKey: meKeys.oauthConnections(),
    enabled,
    // Offline, a check fails and says so; a paused one would leave the last answer looking checked.
    networkMode: 'always',
    // 'always' turns this off by default: without it a failed read stays after the network returns.
    refetchOnReconnect: true,
    ...(live && {refetchOnMount: 'always' as const, refetchOnWindowFocus: 'always' as const}),
    queryFn: async (): Promise<OAuthConnectionRead[]> => {
      const result = await fetchMyConnections();
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** The row's status is server-computed: refetch the list instead of patching it. */
export function useRevokeOAuthConnection() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: async (id) => {
      const result = await revokeMyConnection(id);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: meKeys.oauthConnections()});
    },
  });
}
