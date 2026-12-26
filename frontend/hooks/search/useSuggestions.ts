/**
 * The AI-suggested terms of a strategy's concepts, on the browser's side: the read, which polls
 * while a run is under way, the start of a run, and what the person did with a candidate.
 * Nothing is kept in the browser's storage.
 */
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isAnswerLost, isRouteMissing, isStrategyChanged} from '@/lib/search/searchErrors';
import {startMessage} from '@/lib/search/suggestionMessages';
import {
  decideSuggestions,
  fetchSuggestions,
  startSuggestion,
  type SuggestionRun,
  type SuggestionsRead,
  type SuggestionStart,
  type Verdict,
} from '@/services/suggestionService';
import {forThisAccount} from '@/stores/protocolStartText';

export const SUGGEST_POLL_MS = 2000;

/** A decision on its way; `failed` waits for the next press to be sent again. */
interface Pending {
  runId: string;
  conceptId: string;
  candidate: number;
  verdict: Verdict;
  failed: boolean;
}

interface Refusal {
  conceptId: string;
  message: string;
  requestId: string;
}

export interface Suggestions {
  state: SuggestionsRead | undefined;
  /** `false`: the server has no such route. */
  available: boolean;
  /** Why the suggestions could not be read, while there is no state. */
  loadError: Error | null;
  reload(): void;
  runOf(conceptId: string): SuggestionRun | undefined;
  /** `false`, and nothing is sent: there is no state yet, or a start is under way. */
  start(conceptId: string, version: number): boolean;
  /** The concept whose start is under way. */
  starting: string | null;
  refusal: {conceptId: string; message: string} | null;
  decide(run: SuggestionRun, index: number, verdict: Verdict): void;
  /** Recorded, or on its way. */
  decided(run: SuggestionRun, index: number): boolean;
  /** A decision about this concept did not reach the server. */
  unrecorded(conceptId: string): boolean;
  recordAgain(): void;
}

const decisionKey = (runId: string, candidate: number) => `${runId}:${candidate}`;

/** `enabled`: the person may ask, and the strategy is on screen. */
export function useSuggestions(projectId: string, enabled: boolean, onStrategyChanged: () => void): Suggestions {
  const queryClient = useQueryClient();
  const key = screeningKeys.suggestions(projectId);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({signal}): Promise<SuggestionsRead> => {
      const result = await forThisAccount(fetchSuggestions(projectId));
      // Cancelled by a write: what it says was true before it.
      signal.throwIfAborted();
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    // Offline, it fails and says so, instead of waiting in silence.
    networkMode: 'always',
    // A failed poll keeps the last answer, so polling goes on while that answer says running.
    refetchInterval: ({state: {data}}) => (data?.runs.some((run) => run.status === 'running') ? SUGGEST_POLL_MS : false),
  });

  /** A read is owed: a write failed, or stopped one on its way. */
  const owed = useRef(false);
  /** A read on its way would put the older state back. */
  const stopReading = () => {
    if (queryClient.isFetching({queryKey: key})) owed.current = true;
    return forThisAccount(queryClient.cancelQueries({queryKey: key}));
  };
  /** When a write ends. A write still under way that stops this read owes it again. */
  const payRead = () => {
    if (!owed.current) return;
    owed.current = false;
    // Not returned: a press while the write waited for the read would never be sent.
    void queryClient.invalidateQueries({queryKey: key});
  };

  /** The request id of each concept whose start has no known answer. */
  const requests = useRef(new Map<string, string>());
  const [refused, setRefused] = useState<Refusal | null>(null);
  // The run is there after all: the refusal is taken back, for good.
  if (refused && query.data?.runs.some((run) => run.request_id === refused.requestId)) setRefused(null);

  const starting = useSingleFlightMutation<void, SuggestionStart>({
    networkMode: 'always',
    mutationFn: async (body) => {
      await stopReading();
      const result = await forThisAccount(startSuggestion(projectId, body));
      await stopReading();
      if (result.ok) {
        requests.current.delete(body.concept_id);
        queryClient.setQueryData(key, result.data);
        return;
      }
      if (!isAnswerLost(result.error)) requests.current.delete(body.concept_id);
      if (isStrategyChanged(result.error)) onStrategyChanged();
      setRefused({conceptId: body.concept_id, requestId: body.request_id, message: startMessage(result.error)});
      owed.current = true;
    },
    onSettled: payRead,
  });

  // The ref is what the sending loop reads, between renders and after an unmount too.
  const queue = useRef<Pending[]>([]);
  const [waiting, setWaiting] = useState<Pending[]>([]);
  const [recorded, setRecorded] = useState<ReadonlySet<string>>(new Set<string>());
  const keep = (next: Pending[]) => {
    queue.current = next;
    setWaiting(next);
  };

  /** One request at a time, with every decision of one run, until only failed ones are left. */
  const sending = useSingleFlightMutation<void, void>({
    networkMode: 'always',
    mutationFn: async () => {
      const firstToSend = () => queue.current.find((one) => !one.failed);
      let next = firstToSend();
      while (next) {
        const {runId} = next;
        const batch = queue.current.filter((one) => one.runId === runId);
        await stopReading();
        const result = await forThisAccount(
          decideSuggestions(
            projectId,
            runId,
            batch.map(({candidate, verdict}) => ({candidate, verdict})),
          ),
        ).catch((error: unknown) => {
          // The account changed: what waits is the earlier one's, and is never sent.
          keep([]);
          throw error;
        });
        await stopReading();
        if (result.ok) {
          queryClient.setQueryData<SuggestionsRead>(
            key,
            (state) => state && {...state, runs: state.runs.map((run) => (run.id === runId ? result.data : run))},
          );
          const sent = new Set(batch.map((one) => decisionKey(runId, one.candidate)));
          setRecorded((before) => new Set([...before, ...sent]));
          // By key: a press during the request copies what waits.
          keep(queue.current.filter((one) => !sent.has(decisionKey(one.runId, one.candidate))));
        } else {
          keep(queue.current.map((one) => (one.runId === runId ? {...one, failed: true} : one)));
          owed.current = true;
        }
        next = firstToSend();
      }
    },
    onSettled: payRead,
  });

  const sendAll = (more: Pending[] = []) => {
    keep([...queue.current, ...more].map((one) => ({...one, failed: false})));
    // A loop under way takes what was just added.
    sending.mutate();
  };

  const runOf = (conceptId: string) => query.data?.runs.find((run) => run.concept_id === conceptId);

  return {
    state: query.data,
    available: !isRouteMissing(query.error),
    loadError: query.data ? null : query.error,
    reload: () => void query.refetch(),
    runOf,
    start(conceptId, version) {
      const state = query.data;
      if (!state) return false;
      const kept = requests.current.get(conceptId);
      // A run the state shows under the kept id answered it: this press is a new request.
      const requestId = kept && !state.runs.some((run) => run.request_id === kept) ? kept : crypto.randomUUID();
      requests.current.set(conceptId, requestId);
      const taken = starting.mutate({
        request_id: requestId,
        concept_id: conceptId,
        strategy_version: version,
        sends_question: state.sends_question,
      });
      if (taken) setRefused(null);
      return taken;
    },
    starting: starting.isPending ? starting.variables.concept_id : null,
    refusal: refused && {conceptId: refused.conceptId, message: refused.message},
    decide(run, index, verdict) {
      const there = queue.current.some((one) => one.runId === run.id && one.candidate === index);
      sendAll(there ? [] : [{runId: run.id, conceptId: run.concept_id, candidate: index, verdict, failed: false}]);
    },
    decided: (run, index) =>
      run.candidates.some((one) => one.index === index && one.decision !== null) ||
      recorded.has(decisionKey(run.id, index)) ||
      waiting.some((one) => one.runId === run.id && one.candidate === index),
    unrecorded: (conceptId) => waiting.some((one) => one.failed && one.conceptId === conceptId),
    recordAgain: () => sendAll(),
  };
}
