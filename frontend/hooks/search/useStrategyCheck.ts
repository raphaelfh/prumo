/**
 * The check of the saved query on PubMed. One check per text: asking again for
 * a text already answered costs nothing, and an answer belongs to its own text,
 * so a late one of an older query never takes the place of a newer one.
 */
import {keepPreviousData, useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {checkPubmedQuery, type PubmedCheckRead} from '@/services/searchService';

export interface StrategyCheck {
  /** The last answer; while a newer text is asked, the one of the older text. */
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

/** Whether the total is about an earlier query than the strategy on screen: `unsaved`, or saved and not answered yet. */
export const isOutdated = (check: StrategyCheck, queryText: string | null, unsaved: boolean): boolean =>
  check.result !== undefined && (unsaved || check.askedText !== queryText);

/** `queryText`: the saved query, or `null` when there is nothing to ask. */
export function useStrategyCheck(projectId: string, queryText: string | null): StrategyCheck {
  const check = useQuery({
    queryKey: screeningKeys.pubmedCheck(projectId, queryText),
    queryFn: async () => {
      const askedAt = Date.now();
      const answer = await checkPubmedQuery(projectId, queryText ?? '');
      if (!answer.ok) throw answer.error;
      return {result: answer.data, askedText: queryText ?? '', askedAt};
    },
    enabled: queryText !== null,
    placeholderData: keepPreviousData,
    // Asked when the text changes, never because time passed or the window came back.
    staleTime: Infinity,
    // A failed one too waits for *Check again*.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const data = queryText === null ? undefined : check.data;

  return {
    result: data?.result,
    askedAt: data?.askedAt ?? 0,
    askedText: data?.askedText,
    checking: check.isFetching,
    failed: queryText === null ? null : check.error,
    checkAgain: () => void check.refetch(),
  };
}
