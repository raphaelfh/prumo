/**
 * The strategy as it stands, for a place that does not write it: what the server
 * holds, or the draft kept in `stores/strategyDrafts`. It sends and drops nothing.
 */
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {fetchStrategy, type StrategyPageRead, type StrategyRead} from '@/services/strategyService';
import {isDirty, useStrategySession, type StrategySession} from '@/stores/strategyDrafts';

export interface StrategyReading {
  page: StrategyPageRead | undefined;
  /** Why the strategy could not be read. */
  loadError: Error | null;
  /** Reads the strategy and the searches list again; ends when the strategy was read, or could not be. */
  reload(): Promise<void>;
  /** `null`: nothing saved, or after the draft's `startOver`. */
  document: StrategyDocument | null;
  /** The version the draft started from, with its query text. */
  saved: StrategyRead | null;
  /** An edit not saved, a refused text, or a conflict not answered. */
  unsaved: boolean;
}

/** How the saving of the strategy stands. */
export type StrategyState = 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict';

/** The newer of the cached strategy and one just answered: an older read never wins. */
export function newer(cached: StrategyRead | null | undefined, next: StrategyRead | null): StrategyRead | null {
  return cached && (next === null || next.row_version < cached.row_version) ? cached : next;
}

export function strategyQueryOptions(queryClient: QueryClient, projectId: string) {
  const queryKey = screeningKeys.strategy(projectId);
  return {
    queryKey,
    queryFn: async (): Promise<StrategyPageRead> => {
      const result = await fetchStrategy(projectId);
      if (!result.ok) throw result.error;
      const cached = queryClient.getQueryData<StrategyPageRead>(queryKey);
      return {...result.data, strategy: newer(cached?.strategy, result.data.strategy)};
    },
  };
}

/** Whether what is on screen is the server's: nothing typed here would be replaced. */
export function followsServer(session: StrategySession, server: StrategyRead | null): boolean {
  const {local} = session;
  if (!local) return true;
  if (session.conflict || session.refused || isDirty(session)) return false;
  // After *Start over* the saved one stays away.
  if (!local.document && local.base) return false;
  return (server?.row_version ?? 0) > (local.base?.row_version ?? 0);
}

/** What a session and the server's strategy put on screen. */
export function strategyView(
  session: StrategySession,
  server: StrategyRead | null,
): Pick<StrategyReading, 'document' | 'saved' | 'unsaved'> & {state: StrategyState} {
  const following = followsServer(session, server);
  const dirty = !following && isDirty(session);
  return {
    document: following ? (server?.document ?? null) : (session.local?.document ?? null),
    saved: following ? server : (session.local?.base ?? null),
    unsaved: dirty || session.refused || session.conflict !== null,
    state: session.conflict ? 'conflict' : session.status !== 'idle' ? session.status : dirty ? 'waiting' : 'saved',
  };
}

export function useStrategyRead(projectId: string, enabled: boolean): StrategyReading {
  const queryClient = useQueryClient();
  const query = useQuery({
    ...strategyQueryOptions(queryClient, projectId),
    enabled,
    refetchOnMount: 'always',
    // `always` counts for a mount only. Opening the Search view turns `enabled` on, and the document
    // may have read the strategy long before a colleague saved one.
    staleTime: 0,
  });
  const session = useStrategySession(projectId);
  const {document, saved, unsaved} = strategyView(session, query.data?.strategy ?? null);
  return {
    page: query.data,
    loadError: query.error,
    async reload() {
      void queryClient.invalidateQueries({queryKey: screeningKeys.searches(projectId)});
      await query.refetch();
    },
    document,
    saved,
    unsaved,
  };
}
