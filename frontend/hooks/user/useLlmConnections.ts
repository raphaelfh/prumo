/** TanStack reads and user-scope mutations for the viewer's connections and the registry (§4). */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {meKeys} from '@/lib/query-keys';
import {
  addConnection,
  deleteMyConnection,
  fetchMyConnections,
  fetchProviders,
  verifyMyConnection,
  type AddedKey,
  type LlmConnectionDeleteResult,
  type LlmConnectionRead,
  type LlmConnectionVerifyResult,
  type ProviderRead,
  type UserConnectionCreateRequest,
} from '@/services/llmConnectionsService';

const STALE_MS = 5 * 60_000;

export function useMyConnections() {
  return useQuery({
    queryKey: meKeys.connections(),
    staleTime: STALE_MS,
    queryFn: async (): Promise<LlmConnectionRead[]> => {
      const result = await fetchMyConnections();
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useProviders() {
  return useQuery({
    queryKey: meKeys.providers(),
    staleTime: STALE_MS,
    queryFn: async (): Promise<ProviderRead[]> => {
      const result = await fetchProviders();
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/**
 * After a key came or went. Every part that uses the AI carries in its own read whether it can run
 * (the engine, a protocol draft, suggested terms, the AI in screening), so all of them are asked again.
 */
export function useKeysChanged() {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries();
}

/** A key of the viewer's own, or with a project id one that everybody in it shares. */
export function useAddConnection(projectId: string | null) {
  const keysChanged = useKeysChanged();
  return useMutation<AddedKey, Error, UserConnectionCreateRequest>({
    mutationFn: async (body) => {
      const result = await addConnection(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // Also after a failure: an answer that was lost may have stored the key.
    onSettled: keysChanged,
  });
}

export function useDeleteMyConnection() {
  const keysChanged = useKeysChanged();
  return useMutation<LlmConnectionDeleteResult, Error, string>({
    mutationFn: async (id) => {
      const result = await deleteMyConnection(id);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: keysChanged,
  });
}

export function useVerifyMyConnection() {
  const keysChanged = useKeysChanged();
  return useMutation<LlmConnectionVerifyResult, Error, string>({
    mutationFn: async (id) => {
      const result = await verifyMyConnection(id);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: keysChanged,
  });
}
