import {useMutation, useQuery, useQueryClient, type QueryClient, type UseMutationResult, type UseQueryResult} from '@tanstack/react-query';

import {useAuth} from '@/contexts/AuthContext';
import {invalidateProtocol} from '@/hooks/protocol/invalidateProtocol';
import {ApiError} from '@/integrations/api/client';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {fetchDraft, startDraft, type ProtocolDraft, type ProtocolDraftState} from '@/services/protocolDraftService';
import {clearStartText, returnStartText, startTextOf} from '@/stores/protocolStartText';

export const DRAFT_POLL_MS = 2000;

/** The caller's own draft that gave nothing back, latest or kept beside a colleague's. */
export function myEndedDraft(state: ProtocolDraftState | undefined): ProtocolDraft | null {
  const own = [state?.draft, state?.kept].find((draft) => draft?.mine && (draft.status === 'failed' || draft.status === 'nothing'));
  return own ?? null;
}

/**
 * One state read, and what follows from it: the text of my draft that gave nothing goes back to the
 * box, and a draft newer than the protocol on screen makes the page read it again.
 */
async function readDraft(queryClient: QueryClient, projectId: string, userId: string | undefined): Promise<ProtocolDraftState> {
  const result = await fetchDraft(projectId);
  if (!result.ok) throw result.error;
  const mine = myEndedDraft(result.data);
  if (mine?.input_text) returnStartText(projectId, mine.id, mine.input_text);
  const version = result.data.draft?.version;
  const documentKey = protocolKeys.document(projectId);
  const shown = queryClient.getQueryData<ProtocolRead>(documentKey);
  if (shown && version != null && version > (shown.version ?? 0)) {
    void queryClient.invalidateQueries({queryKey: documentKey});
    void invalidateProtocol(queryClient, projectId, userId);
  }
  return result.data;
}

/** Where the project's draft is. `enabled` is the right to edit: only managers may ask. */
export function useProtocolDraft(projectId: string, enabled: boolean): UseQueryResult<ProtocolDraftState, Error> {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  return useQuery<ProtocolDraftState, Error>({
    queryKey: protocolKeys.draft(projectId),
    queryFn: () => readDraft(queryClient, projectId, user?.id),
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    // A failed poll keeps the last answer, so polling goes on while that answer says running.
    refetchInterval: (query) => (query.state.data?.draft?.status === 'running' ? DRAFT_POLL_MS : false),
  });
}

export function useStartDraft(projectId: string): UseMutationResult<ProtocolDraftState, Error, string> {
  const queryClient = useQueryClient();
  const queryKey = protocolKeys.draft(projectId);
  return useMutation<ProtocolDraftState, Error, string>({
    mutationFn: async (text) => {
      const result = await startDraft(projectId, text);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: async (state, sent) => {
      // A read already on its way would put the old state back.
      await queryClient.cancelQueries({queryKey});
      queryClient.setQueryData(queryKey, state);
      // The server has the text now, so this browser lets go of it: leaving asks nothing.
      if (startTextOf(projectId).trim() === sent.trim()) clearStartText(projectId);
    },
    onError: (error) => {
      // Somebody else is drafting, or the engine changed: the state read says which.
      if (error instanceof ApiError && error.status === 409) void queryClient.invalidateQueries({queryKey});
    },
  });
}
