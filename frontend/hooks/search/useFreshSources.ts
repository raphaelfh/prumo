/**
 * The protocol's query and the list of searches, read again together. A run started from Sources stands
 * on both: from an old protocol it would run an old query, from an old list a query already run.
 */
import {focusManager, type QueryClient} from '@tanstack/react-query';
import {useEffect, useEffectEvent, useRef, useState} from 'react';

import {useViewActive} from '@/contexts/ViewActiveContext';
import {sourcesQueryOptions, useSourcesQuery, type SourcesRead} from '@/hooks/protocol/useProtocolQuery';
import {searchesQueryOptions, useSearches} from '@/hooks/search/useSearches';
import type {SourcesUnread} from '@/lib/search/searchErrors';
import type {SearchRow} from '@/services/searchService';
import type {ProtocolQueryRead} from '@/services/strategyService';

/** `asking`: one of the two has not answered yet. `failed`: the last read of one of them failed. */
export type Freshness = 'asking' | 'fresh' | 'failed';

export interface FreshSources {
  sources: SourcesRead;
  searches: ReturnType<typeof useSearches>;
  state: Freshness;
  /** Reads both again; it runs nothing. */
  ask(): void;
}

/** On mount, on each return to the view and when the window is looked at again, both are asked. */
export function useFreshSources(projectId: string): FreshSources {
  const active = useViewActive();
  const sources = useSourcesQuery(projectId, true);
  const searches = useSearches(projectId);
  const [asking, setAsking] = useState(true);
  // From the render that shows the view: no frame of it offers a run on what was read before.
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) setAsking(true);
  }

  const turn = useRef(0);
  const readBoth = () => {
    turn.current += 1;
    const mine = turn.current;
    // A read that fails ends here too: the queries say so. An earlier turn says nothing of a later one.
    void Promise.all([sources.reload(), searches.refetch()]).then(() => {
      if (mine === turn.current) setAsking(false);
    });
  };
  const ask = () => {
    setAsking(true);
    readBoth();
  };
  // On mount and on a return `asking` is already true.
  const readNow = useEffectEvent(readBoth);
  const askNow = useEffectEvent(ask);
  useEffect(() => {
    if (!active) return;
    readNow();
    return focusManager.subscribe((focused) => {
      if (focused) askNow();
    });
  }, [active]);

  // Not `isFetching`: the polling of an import asks nothing about a run, and turns nothing off.
  const failed = sources.error !== null || searches.isError;
  const answered = sources.answered && searches.data !== undefined;
  return {sources, searches, state: asking ? 'asking' : failed ? 'failed' : answered ? 'fresh' : 'asking', ask};
}

/**
 * Both as they are now, for a press. What is on its way is dropped first, so no answer older than the
 * press is used. A server without the protocol's query gives `read: null`. After any other failure it
 * says which of the two failed, once both have ended.
 */
export async function readAgain(
  client: QueryClient,
  projectId: string,
): Promise<{read: ProtocolQueryRead | null; searches: SearchRow[]} | {unread: SourcesUnread}> {
  const protocol = sourcesQueryOptions(projectId);
  const list = searchesQueryOptions(projectId);
  await Promise.all([
    client.cancelQueries({queryKey: protocol.queryKey, exact: true}),
    client.cancelQueries({queryKey: list.queryKey, exact: true}),
  ]);
  const [read, rows] = await Promise.allSettled([
    client.fetchQuery({...protocol, staleTime: 0}),
    client.fetchQuery({...list, staleTime: 0}),
  ]);
  if (read.status === 'fulfilled' && rows.status === 'fulfilled') {
    return {read: read.value, searches: rows.value.searches};
  }
  if (read.status === 'fulfilled') return {unread: 'searches'};
  return {unread: rows.status === 'fulfilled' ? 'protocol' : 'both'};
}
