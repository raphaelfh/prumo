/**
 * PubMed's count of each term of the strategy, alone. Five terms a call, one
 * call after the other; no further call once `asking` is not `now`. A term
 * counted is not asked again.
 */
import {useEffect, useRef, useState} from 'react';

import {collapse, type Term} from '@/lib/search/strategyDocument';
import {countTerms, type TermCount} from '@/services/strategyService';

/** `TermCountsRequest` of the server. */
const PER_CALL = 5;

/** What PubMed is asked: a text has no case there. */
const keyOf = (term: Term) =>
  term.kind === 'mesh'
    ? `mesh:${term.descriptor}:${term.narrower ?? true}`
    : `${term.kind}:${collapse(term.text).toLowerCase()}`;

const UNCOUNTED: TermCount = {status: 'not_counted', count: null, skipped: false};

export interface TermCounts {
  /** `counting`: asked, or about to be. `undefined`: no count, and none on its way. */
  countOf(term: Term): TermCount | 'counting' | undefined;
  /** A term was asked for and not counted, and can be asked for now. */
  canCountAgain: boolean;
  countAgain(): void;
}

/** `soon`: the terms are being saved or checked first. `never`: nothing leads to a count as things are. */
type Asking = 'now' | 'soon' | 'never';

export function useTermCounts(projectId: string, terms: Term[], asking: Asking): TermCounts {
  const ready = asking === 'now';
  const [counts, setCounts] = useState<ReadonlyMap<string, TermCount>>(new Map());
  const [attempt, setAttempt] = useState(0);
  /** What the loop reads: the terms on screen, and every answer as soon as it arrives. */
  const latest = useRef(terms);
  const answered = useRef(new Map<string, TermCount>());
  /** The loop before this one: its call ends before the next is sent. */
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    latest.current = terms;
  });
  const signature = JSON.stringify(terms.map(keyOf));

  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    const run = async () => {
      // Each term once per loop, whatever the answer: a failed one waits for the next.
      const asked = new Set<string>();
      while (!stopped) {
        const batch = latest.current
          .filter((term) => !asked.has(keyOf(term)) && answered.current.get(keyOf(term))?.status !== 'counted')
          .slice(0, PER_CALL);
        if (batch.length === 0) return;
        const result = await countTerms(projectId, batch);
        batch.forEach((term, index) => {
          asked.add(keyOf(term));
          answered.current.set(keyOf(term), (result.ok && result.data.counts[index]) || UNCOUNTED);
        });
        setCounts(new Map(answered.current));
        // Refused, or PubMed failed a term: the next call would fare no better. After `not_counted` (the
        // quota or the time ended) it goes on: the server still answers the terms it counted today, for
        // anybody, and which ones they are is not known here.
        if (!result.ok || result.data.counts.some((count) => count.status === 'failed')) {
          for (const term of latest.current) {
            if (!answered.current.has(keyOf(term))) answered.current.set(keyOf(term), UNCOUNTED);
          }
          setCounts(new Map(answered.current));
          return;
        }
      }
    };
    queue.current = queue.current.then(run);
    return () => {
      stopped = true;
    };
  }, [projectId, ready, signature, attempt]);

  return {
    countOf: (term) => counts.get(keyOf(term)) ?? (asking === 'never' ? undefined : 'counting'),
    canCountAgain: ready && terms.some((term) => {
      const count = counts.get(keyOf(term));
      return count !== undefined && count.status !== 'counted';
    }),
    countAgain() {
      // Forgotten first: their rows read as counting until the new answer.
      for (const [key, count] of answered.current) {
        if (count.status !== 'counted') answered.current.delete(key);
      }
      setCounts(new Map(answered.current));
      setAttempt((current) => current + 1);
    },
  };
}
