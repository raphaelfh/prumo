/**
 * Ten records of the saved query on PubMed, asked only once the person chose an order. An answer
 * carries what it was asked with, so a list on screen always says which query it is of.
 */
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';

import {screeningKeys} from '@/lib/query-keys/screening';
import {readPubmedRecords, type PubmedRecordsRead, type RecordsOrder} from '@/services/searchService';

/** The last page the server takes, counted from 0. */
export const LAST_PAGE = 99;

interface Answer {
  read: PubmedRecordsRead;
  askedText: string;
  order: RecordsOrder;
  page: number;
}

interface PubmedRecordsState {
  /** The order pressed last; `null`: none yet, so nothing is asked. */
  order: RecordsOrder | null;
  page: number;
  /** The last answer of the project; kept while another page is asked, and when that fails. */
  shown: Answer | null;
  loading: boolean;
  /** Why the page now due did not come. */
  failed: Error | null;
  /** The first ten of an order. */
  show(order: RecordsOrder): void;
  /** The next ten of the same order. Nothing after the last page. */
  another(): void;
  again(): void;
}

/**
 * `askedText`: the saved query, or `null` while it has no checked count above 0. Nothing is asked while
 * not `visible`. `randomClosed`: the query has too many records for a random order, which is then not asked.
 */
export function usePubmedRecords(
  projectId: string,
  askedText: string | null,
  visible: boolean,
  randomClosed: boolean,
): PubmedRecordsState {
  const [chosen, setChosen] = useState<{order: RecordsOrder | null; page: number; text: string | null}>({
    order: null,
    page: 0,
    text: null,
  });
  const {order} = chosen;
  // A page belongs to the query it was asked of: another one starts at its first ten.
  const page = chosen.text === askedText ? chosen.page : 0;

  const records = useQuery({
    queryKey: screeningKeys.pubmedRecords(projectId, askedText, order, page),
    queryFn: async (): Promise<Answer> => {
      // `enabled` lets neither be null here.
      const asked = {askedText: askedText ?? '', order: order ?? 'best', page};
      const answer = await readPubmedRecords(projectId, asked.askedText, asked.order, page);
      if (!answer.ok) throw answer.error;
      return {read: answer.data, ...asked};
    },
    enabled: visible && order !== null && askedText !== null && !(order === 'random' && randomClosed),
    // As the check: asked when the query, the order or the page changes, never because time passed.
    staleTime: Infinity,
    // Offline too it is tried, and ends as a lost answer instead of waiting unsaid.
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  // The last answer outlives a newer page that is pending or has failed: its query has none.
  const [kept, setKept] = useState<{projectId: string; answer: Answer} | null>(null);
  if (records.data && records.data !== kept?.answer) setKept({projectId, answer: records.data});

  return {
    order,
    page,
    shown: records.data ?? (kept?.projectId === projectId ? kept.answer : null),
    loading: records.isFetching,
    failed: askedText === null ? null : records.error,
    show: (next) => setChosen({order: next, page: 0, text: askedText}),
    another: () => {
      if (page < LAST_PAGE) setChosen({order, page: page + 1, text: askedText});
    },
    again: () => void records.refetch(),
  };
}
