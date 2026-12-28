/**
 * A search on ClinicalTrials.gov: the check of the picked concepts, the count of
 * each of their words, and the run. Nothing is sent until one of them is called.
 */
import {useMutation} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import {unwrap, useSearchWrite} from '@/hooks/search/usePubmedSearch';
import {isStrategyChanged, registerErrorMessage} from '@/lib/search/searchErrors';
import {
  checkRegisterSearch,
  countRegisterWords,
  runRegisterSearch,
  type RegisterCheck,
  type RegisterPick,
  type RegisterWordCount,
} from '@/services/registerSearchService';

/** `RegisterWordsRequest` of the server. */
const PER_CALL = 5;

export function useRegisterCheck(projectId: string) {
  return useMutation<RegisterCheck, Error, RegisterPick>({
    mutationFn: (pick) => unwrap(checkRegisterSearch(projectId, pick)),
  });
}

export function useRunRegister(projectId: string) {
  const [refusedVersion, setRefusedVersion] = useState<number | null>(null);
  const run = useSearchWrite(
    projectId,
    (pick: RegisterPick) => runRegisterSearch(projectId, pick),
    {
      onRefused: (error, pick) => {
        if (isStrategyChanged(error)) setRefusedVersion(pick.strategy_version);
      },
      whenGone: {source: 'clinicaltrials', why: (error) => registerErrorMessage(error, 'unnamed', 'run')},
      run: {source: 'clinicaltrials', from: 'register'},
    },
  );
  /** `refusedVersion`: known no longer to be the current strategy, before a newer one is read. */
  return {...run, refusedVersion};
}

/**
 * How many studies each word finds alone. Five words a call, one call at a time;
 * it stops at the first word not counted, and at a call that fails. A word
 * counted is not asked again.
 */
export function useRegisterWords(projectId: string) {
  const [counts, setCounts] = useState<ReadonlyMap<string, RegisterWordCount>>(new Map());
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  /** What the loop reads: every answer as soon as it arrives. */
  const known = useRef(new Map<string, RegisterWordCount>());
  /** Grows with each stop: a loop of an earlier turn sends nothing more. */
  const turn = useRef(0);
  /** The loop before this one: its call ends before the next is sent. */
  const queue = useRef(Promise.resolve());

  const stop = () => {
    turn.current += 1;
    setAsking(false);
    setError(null);
    return turn.current;
  };
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  /** `since`: what `stop` answered; nothing is asked when another stop followed it. */
  const ask = (words: string[], since?: number) => {
    if (since !== undefined && since !== turn.current) return;
    const mine = stop();
    // What was not counted is asked again, and reads as on its way until then.
    for (const [word, count] of known.current) {
      if (count.status !== 'counted') known.current.delete(word);
    }
    setCounts(new Map(known.current));
    setAsking(true);
    const loop = async () => {
      let left = [...new Set(words)].filter((word) => !known.current.has(word));
      while (left.length > 0 && mine === turn.current) {
        const batch = left.slice(0, PER_CALL);
        left = left.slice(PER_CALL);
        const result = await countRegisterWords(projectId, batch);
        if (result.ok) {
          batch.forEach((word, index) => {
            const count = result.data.counts[index];
            if (count) known.current.set(word, count);
          });
          setCounts(new Map(known.current));
          // The quota or the time ended, or the register failed: the next call would fare no better.
          if (result.data.counts.some((count) => count.status !== 'counted')) break;
        } else {
          if (mine === turn.current) setError(result.error);
          break;
        }
      }
      if (mine === turn.current) setAsking(false);
    };
    queue.current = queue.current.then(loop);
  };

  return {
    ask,
    stop,
    asking,
    error,
    countOf: (word: string) => counts.get(word),
  };
}
