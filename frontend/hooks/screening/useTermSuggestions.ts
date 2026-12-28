/**
 * AI-suggested key terms at one place: the read, which polls while a run is under way, the start of a
 * run, and what the person did with a candidate. Mounted only where a suggestion may show, and anew for
 * another record or another answer, so nothing of one place is drawn at the next.
 */
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';

import type {TermPanel} from '@/hooks/screening/useTermPanel';
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isAnswerLost} from '@/lib/search/searchErrors';
import {startMessage} from '@/lib/search/suggestionMessages';
import {
  chooseTermSuggestion,
  fetchTermSuggestions,
  startTermSuggestions,
  type SuggestedKeyTerm,
  type TermSuggestionChoice,
  type TermSuggestionsRead,
} from '@/services/termSuggestionsService';

const POLL_MS = 2000;

export type SuggestionsPlace = NonNullable<TermPanel['place']>;

/** What the person did here with a candidate, before the read has it. */
interface Chosen {
  candidate: SuggestedKeyTerm;
  state: 'used' | 'dismissed' | 'back';
}

const isRefused = (error: Error | null) => error instanceof ApiError && error.status >= 400 && error.status < 500;

export function useTermSuggestions(place: SuggestionsPlace, putInUse: TermPanel['putInUse']) {
  const queryClient = useQueryClient();
  const queryKey = screeningKeys.termSuggestions(place.projectId, place.key);
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<TermSuggestionsRead> => {
      const result = await fetchTermSuggestions(place);
      if (!result.ok) throw result.error;
      return result.data;
    },
    staleTime: 0,
    refetchOnMount: 'always',
    // The engine or the key may have been changed in another tab, and the page names it.
    refetchOnWindowFocus: true,
    retry: (failures, error) => !isRefused(error) && failures < 1,
    refetchInterval: ({state: {data, error}}) =>
      data?.run?.status === 'running' && !isRefused(error) ? POLL_MS : false,
  });
  const run = query.data?.run ?? null;

  /** `isOpen`: whether the request reached the server is unknown, so the next press sends the same id. */
  const [refused, setRefused] = useState<{requestId: string; message: string; isOpen: boolean} | null>(null);
  // It did: the run is there.
  if (refused && run?.request_id === refused.requestId) setRefused(null);
  const starting = useSingleFlightMutation<void, {token: string; requestId: string}>({
    networkMode: 'always',
    mutationFn: async ({token, requestId}) => {
      const result = await startTermSuggestions(place, {request_id: requestId, engine_token: token});
      // A read on its way is from before the run.
      await queryClient.cancelQueries({queryKey});
      if (result.ok) {
        queryClient.setQueryData(queryKey, result.data);
        return;
      }
      setRefused({requestId, message: startMessage(result.error), isOpen: isAnswerLost(result.error)});
      void queryClient.invalidateQueries({queryKey});
    },
  });

  const [chosen, setChosen] = useState<ReadonlyMap<string, Chosen>>(new Map());
  const [isChoiceLost, setChoiceLost] = useState(false);
  /** One choice at a time: an Undo must not arrive before what it takes back. */
  const lastChoice = useRef<Promise<unknown>>(Promise.resolve());
  const runId = run?.id ?? '';
  const mark = (candidate: SuggestedKeyTerm, state: Chosen['state']) =>
    setChosen((all) => new Map(all).set(`${runId}:${candidate.index}`, {candidate, state}));
  const send = (candidate: SuggestedKeyTerm, choice: TermSuggestionChoice['choice']) => {
    const sent = lastChoice.current.then(() => chooseTermSuggestion(place, runId, {candidate: candidate.index, choice}));
    lastChoice.current = sent;
    return sent;
  };
  const change = async (candidate: SuggestedKeyTerm, to: 'dismissed' | 'back') => {
    setChoiceLost(false);
    mark(candidate, to);
    const result = await send(candidate, to === 'back' ? 'undismissed' : 'dismissed');
    if (result.ok) return;
    mark(candidate, to === 'back' ? 'dismissed' : 'back');
    setChoiceLost(true);
  };
  const onUse = async (candidate: SuggestedKeyTerm, number: number | null): Promise<void> => {
    setChoiceLost(false);
    mark(candidate, 'used');
    const isStored = await putInUse(
      candidate.text,
      {criterionId: candidate.criterion_id, label: candidate.criterion_text, number},
      () => send(candidate, 'used'),
      () => void onUse(candidate, number),
    );
    if (!isStored) mark(candidate, 'back');
  };

  const stateOf = ({index}: SuggestedKeyTerm) => chosen.get(`${runId}:${index}`)?.state;
  const listed = new Map((run?.candidates ?? []).map((candidate) => [candidate.index, candidate]));
  chosen.forEach(({candidate}, key) => {
    if (key === `${runId}:${candidate.index}`) listed.set(candidate.index, candidate);
  });

  return {
    /** Undefined until it is read. */
    state: query.data,
    /** `false`: the server has no such route, or the record is not in screening now. */
    isThere: !(query.error instanceof ApiError && [404, 405].includes(query.error.status)),
    isUnread: query.isError,
    reload: () => void query.refetch(),
    run,
    isBusy: starting.isPending || run?.status === 'running',
    refusal: refused?.message ?? null,
    start: () => {
      const token = query.data?.engine_token;
      if (!token) return;
      const requestId = refused?.isOpen ? refused.requestId : crypto.randomUUID();
      if (starting.mutate({token, requestId})) setRefused(null);
    },
    /** Those not in use, with the ones dismissed here in their places. */
    rows: [...listed.values()]
      .filter((candidate) => stateOf(candidate) !== 'used')
      .sort((a, b) => a.index - b.index)
      .map((candidate) => ({candidate, isDismissed: stateOf(candidate) === 'dismissed'})),
    isChoiceLost,
    putInUse: (candidate: SuggestedKeyTerm, number: number | null) => void onUse(candidate, number),
    dismiss: (candidate: SuggestedKeyTerm) => void change(candidate, 'dismissed'),
    bringBack: (candidate: SuggestedKeyTerm) => void change(candidate, 'back'),
  };
}
