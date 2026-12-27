/**
 * What PubMed has for each concept of the saved strategy alone, and for the query without it. One
 * concept a call, one call after the other, in the order of the document. An answer belongs to the
 * query text it was asked about: it is current while that is the saved one, and `earlier` after. Beside
 * an edit not saved, a figure the edit changes is `earlier` too.
 */
import {useEffect, useRef, useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';

import {sameQuery} from '@/lib/protocol/searchState';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isRateLimited, isRouteMissing, isStrategyChanged} from '@/lib/search/searchErrors';
import {canCompare, sameFigures, type StrategyDocument} from '@/lib/search/strategyDocument';
import {countConcept, type ConceptCounts, type StrategyRead} from '@/services/strategyService';

export interface ConceptFigure {
  /** `null`: asked for and not counted. */
  count: number | null;
  without: number | null;
  /** Each about terms or limits that are no longer those on screen. */
  countEarlier: boolean;
  withoutEarlier: boolean;
}

export interface ConceptFigures {
  /** `counting`: asked, or about to be. `undefined`: no figure, and none on its way. */
  figureOf(conceptId: string): ConceptFigure | 'counting' | undefined;
  /** A figure was asked for and not given, and can be asked for now. */
  canCountAgain: boolean;
  countAgain(): void;
  /** The server refused for another version, which is being read. */
  reading: boolean;
  /** The last request was refused for the person's quota. */
  quotaSpent: boolean;
}

interface Answer {
  /** The query it is about. */
  query: string;
  counts: ConceptCounts;
}

/** PubMed gave every figure there is to give. */
const isWhole = (counts: ConceptCounts, saved: StrategyRead) =>
  counts.count !== null && (counts.without !== null || !canCompare(saved.document));

const isCurrent = (query: string | undefined, saved: StrategyRead | null) =>
  query !== undefined && saved !== null && sameQuery(query, saved.query_text);

interface Asked {
  saved: StrategyRead | null;
  /** The document on screen while it is not the saved one. */
  unsaved: StrategyDocument | null;
  /** Those with a term, in document order. */
  conceptIds: string[];
  /** As in `useTermCounts`. */
  asking: 'now' | 'soon' | 'never';
  visible: boolean;
  /** The server has another version than `saved`: reads it, and ends whether that worked or not. */
  onChanged: () => Promise<void>;
}

export function useConceptCounts(projectId: string, asked: Asked): ConceptFigures {
  const {saved, unsaved, conceptIds, asking, visible} = asked;
  const queryClient = useQueryClient();
  const ready = asking === 'now' && visible;
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  /** The concepts that a loop ended without, and the query it was about. */
  const [missed, setMissed] = useState<{query: string; ids: string[]} | null>(null);
  /** The query whose last request found the quota spent. */
  const [refusedQuery, setRefusedQuery] = useState<string>();
  /** The version refused as an old one, while the newer is read. */
  const [refusedVersion, setRefusedVersion] = useState<number | null>(null);
  const [available, setAvailable] = useState(true);
  const [attempt, setAttempt] = useState(0);
  /** What the loop reads: the strategy on screen, and every answer as soon as it arrives. */
  const latest = useRef(asked);
  const answered = useRef(new Map<string, Answer>());
  /** The loop before this one: its call ends before the next is sent. */
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    latest.current = asked;
  });
  const signature = JSON.stringify(conceptIds);

  useEffect(() => {
    if (!ready || !available) return;
    let stopped = false;
    const answerOf = (id: string, strategy: StrategyRead) => {
      const answer = answered.current.get(id);
      return isCurrent(answer?.query, strategy) ? answer : undefined;
    };
    const run = async () => {
      // Each concept once per loop, whatever the answer.
      const tried = new Set<string>();
      while (!stopped) {
        const {saved: strategy, conceptIds: ids} = latest.current;
        if (!strategy) return;
        const id = ids.find((one) => {
          const answer = answerOf(one, strategy);
          return !tried.has(one) && !(answer && isWhole(answer.counts, strategy));
        });
        if (id === undefined) return;
        tried.add(id);
        setMissed(null);
        setRefusedQuery(undefined);
        const {row_version: version, query_text: query} = strategy;
        const queryKey = screeningKeys.conceptCounts(projectId, version, id);
        const result = await queryClient
          .fetchQuery({
            queryKey,
            queryFn: async () => {
              const answer = await countConcept(projectId, version, id);
              if (!answer.ok) throw answer.error;
              return answer.data;
            },
            staleTime: Infinity,
            retry: false,
            // Offline too it is tried, and ends as not counted instead of counting without end.
            networkMode: 'always',
          })
          .then(
            (counts) => ({ok: true as const, counts}),
            (error: unknown) => ({ok: false as const, error}),
          );
        const whole = result.ok && isWhole(result.counts, strategy);
        // The cache would give the missing figure as the answer for good.
        if (result.ok && !whole) queryClient.removeQueries({queryKey, exact: true});
        if (!result.ok && isRouteMissing(result.error)) {
          setAvailable(false);
          return;
        }
        const now = latest.current;
        // About a query that is no longer the saved one: the loop of the new one asks.
        if (!isCurrent(query, now.saved)) return;
        if (result.ok) {
          answered.current.set(id, {query, counts: result.counts});
          setAnswers(new Map(answered.current));
          if (whole) continue;
        } else {
          if (isRateLimited(result.error)) setRefusedQuery(query);
          if (isStrategyChanged(result.error) && now.saved?.row_version === version) {
            setRefusedVersion(version);
            void now.onChanged().then(() => setRefusedVersion(null));
          }
        }
        // The next call would fare no better.
        setMissed({query, ids: now.conceptIds.filter((one) => !answerOf(one, strategy))});
        return;
      }
    };
    queue.current = queue.current.then(run);
    return () => {
      stopped = true;
    };
  }, [projectId, queryClient, ready, available, saved?.row_version, saved?.query_text, signature, attempt]);

  const isMissed = (id: string) => isCurrent(missed?.query, saved) && missed?.ids.includes(id) === true;
  const lacks = (id: string) => {
    const answer = answers.get(id);
    const partial = saved && answer && isCurrent(answer.query, saved) && !isWhole(answer.counts, saved);
    return isMissed(id) || Boolean(partial);
  };

  return {
    figureOf(id) {
      if (!available || !conceptIds.includes(id)) return undefined;
      const answer = answers.get(id);
      if (answer && isCurrent(answer.query, saved)) {
        const same = saved && unsaved ? sameFigures(saved.document, unsaved, id) : {count: true, without: true};
        return {...answer.counts, countEarlier: !same.count, withoutEarlier: !same.without};
      }
      if (isMissed(id)) return {count: null, without: null, countEarlier: false, withoutEarlier: false};
      if (answer && answer.counts.count !== null) return {...answer.counts, countEarlier: true, withoutEarlier: true};
      return asking === 'never' ? undefined : 'counting';
    },
    canCountAgain: ready && available && conceptIds.some(lacks),
    countAgain() {
      // Forgotten first: they read as counting until the new answer.
      conceptIds.filter(lacks).forEach((id) => answered.current.delete(id));
      setAnswers(new Map(answered.current));
      setMissed(null);
      setAttempt((current) => current + 1);
    },
    reading: refusedVersion !== null && refusedVersion === saved?.row_version,
    quotaSpent: isCurrent(refusedQuery, saved),
  };
}
