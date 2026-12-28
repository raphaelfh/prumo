/**
 * The key terms the person may see beside a record, read with the record and with those of the
 * next ones. Another record, or another answer on this one, is another read: its terms never show
 * in the place of these.
 */
import {queryOptions, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchKeyTerms, type KeyTermsRead} from '@/services/keyTermsService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

/** A list read less than this ago is not read again when its record opens. */
const FRESH_MS = 30_000;

type Answered = Pick<ScreeningAssignmentRead, 'status' | 'my_decision'>;
/** Where its answer stands: that decides whose terms the person may see. */
export const answerOf = ({status, my_decision}: Answered) => `${status}:${my_decision?.id ?? ''}`;
/** Every record of the queue still waits for the person. */
const UNANSWERED = answerOf({status: 'awaiting_me', my_decision: null});

/** `answer` is left out where no record is open. */
function keyTermsQueryOptions(projectId: string, assignmentId: string | null, answer = '') {
  return queryOptions({
    queryKey:
      assignmentId === null
        ? screeningKeys.homeTerms(projectId)
        : screeningKeys.recordTerms(projectId, assignmentId, answer),
    staleTime: FRESH_MS,
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 1,
    queryFn: async (): Promise<KeyTermsRead> => {
      const result = await fetchKeyTerms({projectId, assignmentId});
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useKeyTerms(
  projectId: string,
  read: (Answered & Pick<ScreeningAssignmentRead, 'id'>) | null,
  ahead: readonly {id: string}[] = [],
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    ahead.forEach(({id}) => void queryClient.prefetchQuery(keyTermsQueryOptions(projectId, id, UNANSWERED)));
  }, [ahead, projectId, queryClient]);
  return useQuery({
    ...keyTermsQueryOptions(projectId, read?.id ?? '', read ? answerOf(read) : UNANSWERED),
    enabled: read !== null,
  });
}

/** What the person may see where no record is open. */
export function useHomeTerms(projectId: string, enabled: boolean) {
  return useQuery({...keyTermsQueryOptions(projectId, null), enabled});
}
