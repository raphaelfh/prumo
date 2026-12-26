/**
 * The AI-suggested terms of a strategy's concepts, on the browser's side: the read, which polls
 * while a run is under way, the start of a run, and what the person did with a candidate.
 * Nothing is kept in the browser's storage.
 */
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {ApiError} from '@/integrations/api/client';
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
import {AccountChanged, accountNow, forThisAccount, useAccountNow} from '@/stores/protocolStartText';

export const SUGGEST_POLL_MS = 2000;
/** Polls that fail in a row before it is told: one or two are a hiccup. */
const TOLD_AFTER = 3;

/** A decision on its way; `failed` waits for the next press to be sent again. */
interface Pending {
  runId: string;
  conceptId: string;
  candidate: number;
  verdict: Verdict;
  failed: boolean;
  /** Whose it is: it is never sent for the next account. */
  account: number;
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
  /**
   * Why the suggestions could not be read: there is no state, the server refused the read, a
   * `reload` failed, or the reads of an open run failed three times in a row.
   */
  loadError: Error | null;
  reload(): void;
  runOf(conceptId: string): SuggestionRun | undefined;
  /** How the open run of this concept goes cannot be read: said there, and not for the page as a whole. */
  lostSight(conceptId: string): boolean;
  /** `false`, and nothing is sent: no state yet, no engine to send to, or a start is under way. */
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

/** Refused for good: asking every two seconds changes nothing. */
const isReadRefused = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

const hasOpenRun = (state: SuggestionsRead | undefined) =>
  state?.runs.some((run) => run.status === 'running') ?? false;

const decisionKey = (runId: string, candidate: number) => `${runId}:${candidate}`;

/** `enabled`: the person may ask, and the strategy is on screen. */
export function useSuggestions(projectId: string, enabled: boolean, onStrategyChanged: () => void): Suggestions {
  const queryClient = useQueryClient();
  const key = screeningKeys.suggestions(projectId);
  /** The request id of each concept whose start has no known answer. */
  const requests = useRef(new Map<string, string>());
  /** A run the server shows under a kept id answered it: the next press is a new request. */
  const forgetAnswered = ({runs}: SuggestionsRead) => {
    for (const run of runs) {
      if (requests.current.get(run.concept_id) === run.request_id) requests.current.delete(run.concept_id);
    }
  };

  const query = useQuery({
    queryKey: key,
    queryFn: async ({signal}): Promise<SuggestionsRead> => {
      const result = await forThisAccount(fetchSuggestions(projectId));
      // Cancelled by a write: what it says was true before it.
      signal.throwIfAborted();
      if (!result.ok) throw result.error;
      forgetAnswered(result.data);
      return result.data;
    },
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    // The engine may have been changed in another tab, and the page names it.
    refetchOnWindowFocus: true,
    // Offline, it fails and says so, instead of waiting in silence.
    networkMode: 'always',
    // An unanswered poll keeps the last answer, so polling goes on while that answer says running.
    refetchInterval: ({state: {data, error}}) =>
      !isReadRefused(error) && hasOpenRun(data) ? SUGGEST_POLL_MS : false,
  });
  /** The age of the state that a `reload` could not replace. */
  const [stale, setStale] = useState<number | null>(null);
  /** The last good read, and how many had failed by then: those after it failed in a row. */
  const [good, setGood] = useState({at: query.dataUpdatedAt, failed: query.errorUpdateCount});
  if (good.at !== query.dataUpdatedAt) setGood({at: query.dataUpdatedAt, failed: query.errorUpdateCount});
  const pollsFail = hasOpenRun(query.data) && query.errorUpdateCount - good.failed >= TOLD_AFTER;
  const toldError = !query.data || isReadRefused(query.error) || stale === query.dataUpdatedAt || pollsFail;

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
        forgetAnswered(result.data);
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
  /** What waits for this account: an earlier one's decisions went with it. */
  const queued = () => queue.current.filter((one) => one.account === accountNow());
  const [kept, setKept] = useState<Pending[]>([]);
  const account = useAccountNow();
  const waiting = kept.filter((one) => one.account === account);
  const [recorded, setRecorded] = useState<ReadonlySet<string>>(new Set<string>());
  const keep = (next: Pending[]) => {
    queue.current = next;
    setKept(next);
  };

  /** One request, with every decision of one run that is to be sent. */
  const sendRun = async (runId: string) => {
    const batch = queued().filter((one) => one.runId === runId && !one.failed);
    await stopReading();
    const result = await forThisAccount(
      decideSuggestions(
        projectId,
        runId,
        batch.map(({candidate, verdict}) => ({candidate, verdict})),
      ),
    );
    await stopReading();
    // By key: a press during the request copies what waits, and its own decision was not sent.
    const sent = new Set(batch.map((one) => decisionKey(runId, one.candidate)));
    const wasSent = (one: Pending) => sent.has(decisionKey(one.runId, one.candidate));
    if (result.ok) {
      queryClient.setQueryData<SuggestionsRead>(
        key,
        (state) => state && {...state, runs: state.runs.map((run) => (run.id === runId ? result.data : run))},
      );
      setRecorded((before) => new Set([...before, ...sent]));
      keep(queued().filter((one) => !wasSent(one)));
    } else {
      keep(queued().map((one) => (wasSent(one) ? {...one, failed: true} : one)));
      owed.current = true;
    }
  };

  /** One request at a time, until only failed decisions are left. */
  const sending = useSingleFlightMutation<void, void>({
    networkMode: 'always',
    mutationFn: async () => {
      const firstToSend = () => queued().find((one) => !one.failed);
      let next = firstToSend();
      while (next) {
        await sendRun(next.runId).catch((error: unknown) => {
          // What waited was the earlier account's and is gone; what the next one pressed is sent.
          if (!(error instanceof AccountChanged)) throw error;
        });
        next = firstToSend();
      }
    },
    onSettled: payRead,
  });

  const sendAll = (more: Pending[] = []) => {
    keep([...queued(), ...more].map((one) => ({...one, failed: false})));
    // A loop under way takes what was just added.
    sending.mutate();
  };

  const runOf = (conceptId: string) => query.data?.runs.find((run) => run.concept_id === conceptId);

  const loadError = toldError ? query.error : null;

  return {
    state: query.data,
    available: !isRouteMissing(query.error),
    loadError,
    reload: () =>
      void query.refetch().then(({isError, dataUpdatedAt}) => {
        if (isError) setStale(dataUpdatedAt);
      }),
    runOf,
    lostSight: (conceptId) => loadError !== null && runOf(conceptId)?.status === 'running',
    start(conceptId, version) {
      const state = query.data;
      if (!state?.engine) return false;
      const requestId = requests.current.get(conceptId) ?? crypto.randomUUID();
      requests.current.set(conceptId, requestId);
      const taken = starting.mutate({
        request_id: requestId,
        concept_id: conceptId,
        strategy_version: version,
        // What the person was told is what is sent, and to whom.
        sends_question: state.sends_question,
        engine: state.engine,
      });
      if (taken) setRefused(null);
      return taken;
    },
    starting: starting.isPending ? starting.variables.concept_id : null,
    refusal: refused && {conceptId: refused.conceptId, message: refused.message},
    decide(run, index, verdict) {
      const there = queued().some((one) => one.runId === run.id && one.candidate === index);
      const one = {runId: run.id, conceptId: run.concept_id, candidate: index, verdict, failed: false};
      sendAll(there ? [] : [{...one, account: accountNow()}]);
    },
    decided: (run, index) =>
      run.candidates.some((one) => one.index === index && one.decision !== null) ||
      recorded.has(decisionKey(run.id, index)) ||
      waiting.some((one) => one.runId === run.id && one.candidate === index),
    unrecorded: (conceptId) => waiting.some((one) => one.failed && one.conceptId === conceptId),
    recordAgain: () => sendAll(),
  };
}
