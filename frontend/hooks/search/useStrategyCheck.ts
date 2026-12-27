/**
 * The check of the saved query on PubMed. One check per text: asking again for
 * a text already answered costs nothing, and an answer belongs to its own text,
 * so a late one of an older query never takes the place of a newer one.
 */
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';

import {screeningKeys} from '@/lib/query-keys/screening';
import {checkPubmedQuery, type PubmedCheckRead} from '@/services/searchService';

interface Answer {
  result: PubmedCheckRead;
  askedText: string;
  askedAt: number;
}

export interface StrategyCheck {
  /** The last answer of the project; kept while a newer text is asked, and when that fails. */
  result: PubmedCheckRead | undefined;
  /** When PubMed was asked, in milliseconds. */
  askedAt: number;
  /** The text `result` is about. */
  askedText: string | undefined;
  checking: boolean;
  /** Why the text given got no answer. */
  failed: Error | null;
  checkAgain(): void;
}

/** Whether the total is an earlier one: the strategy on screen is `unsaved`, or saved and its check is on its way or failed. */
export const isOutdated = (check: StrategyCheck, queryText: string | null, unsaved: boolean): boolean =>
  check.result !== undefined &&
  (unsaved || check.checking || check.failed !== null || check.askedText !== queryText);

/** `queryText`: the saved query, or `null` when there is nothing to ask. */
export function useStrategyCheck(projectId: string, queryText: string | null): StrategyCheck {
  const check = useQuery({
    queryKey: screeningKeys.pubmedCheck(projectId, queryText),
    queryFn: async (): Promise<Answer> => {
      const askedAt = Date.now();
      const answer = await checkPubmedQuery(projectId, queryText ?? '');
      if (!answer.ok) throw answer.error;
      return {result: answer.data, askedText: queryText ?? '', askedAt};
    },
    enabled: queryText !== null,
    // Asked when the text changes, never because time passed or the window came back.
    staleTime: Infinity,
    // Offline too it is tried, and ends as a lost answer instead of waiting unsaid.
    networkMode: 'always',
    // A failed one too waits for *Check again*.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  // The last answer outlives a newer text that is pending or has failed: its query has none.
  const [kept, setKept] = useState<{projectId: string; answer: Answer} | null>(null);
  if (check.data && check.data !== kept?.answer) setKept({projectId, answer: check.data});
  const last = check.data ?? (kept?.projectId === projectId ? kept.answer : undefined);
  const data = queryText === null ? undefined : last;

  return {
    result: data?.result,
    askedAt: data?.askedAt ?? 0,
    askedText: data?.askedText,
    checking: check.isFetching,
    failed: queryText === null ? null : check.error,
    checkAgain: () => void check.refetch(),
  };
}
