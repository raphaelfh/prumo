/**
 * The AI match: how far the reading is, a manager's offer, start and line, and what the AI found.
 *
 * The server marks a result as seen each time it sends one. So what the AI found is asked for only where
 * it shows, is never polled, prefetched or read again by itself, and is forgotten once nothing shows it.
 */
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';

import {useViewActive} from '@/contexts/ViewActiveContext';
import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {aiChoice} from '@/lib/screening/home';
import {
  fetchAiDifferences,
  fetchAiFindings,
  fetchAiOffer,
  fetchAiOrder,
  fetchAiProgress,
  fetchAiResults,
  setAiLine,
  startAiReading,
  type AiLineChange,
  type AiReadingStart,
  type ScreeningAiDifferenceRead,
  type ScreeningAiFindingsRead,
  type ScreeningAiOffer,
  type ScreeningAiOfferRead,
  type ScreeningAiOrderRead,
  type ScreeningAiProgressRead,
  type ScreeningAiResultRead,
} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

export const POLL_MS = 5000;
/** The server serves the order 30 times a minute to one person. */
const ORDER_FRESH_MS = 30_000;
const ORDER_POLL_MS = 60_000;

export const isRefused = (error: Error | null) => error instanceof ApiError && error.status >= 400 && error.status < 500;
const isMoved = (error: unknown) =>
  error instanceof ApiError && ['SCREENING_AI_NOT_IN_PHASE', 'SCREENING_AI_CHECK_OPEN'].includes(error.code);
export const retryOnce = (failures: number, error: Error) => !isRefused(error) && failures < 1;

/** `isShown`: something on the screen says it. It is read again while the AI reads. */
export function useAiReading(projectId: string, isShown: boolean) {
  const isActive = useViewActive();
  return useQuery({
    queryKey: screeningKeys.aiProgress(projectId),
    enabled: isShown && isActive,
    refetchOnMount: 'always',
    retry: retryOnce,
    refetchInterval: ({state: {data, error}}) => (data?.state === 'reading' && !isRefused(error) ? POLL_MS : false),
    queryFn: async (): Promise<ScreeningAiProgressRead> => {
      const result = await fetchAiProgress(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** `isAsked`: a manager is about to agree to it, or may have something left to read. */
export function useAiOffer(projectId: string, isAsked: boolean) {
  const isActive = useViewActive();
  return useQuery({
    queryKey: screeningKeys.aiOffer(projectId),
    enabled: isAsked && isActive,
    // Records arrive and the protocol changes elsewhere: an offer from before is never good enough to agree to.
    staleTime: 0,
    gcTime: 0,
    retry: retryOnce,
    queryFn: async (): Promise<ScreeningAiOfferRead> => {
      const result = await fetchAiOffer(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** A consent was refused because the offer changed: the new one takes the place of the one shown. */
export function putChangedOffer(queryClient: QueryClient, projectId: string, error: Error): void {
  if (!(error instanceof ApiError) || error.code !== 'SCREENING_AI_OFFER_CHANGED') return;
  const offer = error.details?.offer as ScreeningAiOffer | undefined;
  const queryKey = screeningKeys.aiOffer(projectId);
  if (!offer) {
    void queryClient.invalidateQueries({queryKey});
    return;
  }
  queryClient.setQueryData<ScreeningAiOfferRead>(queryKey, (read) => ({outdated: 0, not_read: 0, ...read, offer}));
}

/** What a write of the reading or the line answers is how it stands now. */
async function putProgress(queryClient: QueryClient, projectId: string, progress: ScreeningAiProgressRead) {
  const queryKey = screeningKeys.aiProgress(projectId);
  // A read on its way is from before the write.
  await queryClient.cancelQueries({queryKey});
  queryClient.setQueryData(queryKey, progress);
}

export function useStartAiReading(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation<ScreeningAiProgressRead, AiReadingStart>({
    mutationFn: async (start) => {
      const result = await startAiReading(projectId, start);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: async (progress) => {
      await putProgress(queryClient, projectId, progress);
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiOffer(projectId)});
      void queryClient.invalidateQueries({queryKey: screeningKeys.methods(projectId)});
    },
    onError: (error) => {
      putChangedOffer(queryClient, projectId, error);
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiProgress(projectId)});
    },
  });
}

export function useSetAiLine(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation<ScreeningAiProgressRead, AiLineChange>({
    mutationFn: async (change) => {
      const result = await setAiLine(projectId, change);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (progress) => putProgress(queryClient, projectId, progress),
    // The line is part of the stored choice of who decides, which has a new id now.
    onSettled: () => {
      void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
      // It cuts the list by AI match.
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiOrder(projectId)});
    },
  });
}

/** The choice in force, as the tab has read it. */
function useAiChoice(projectId: string): string {
  const {data} = useQuery({...screeningConfigQueryOptions(projectId), enabled: false});
  return aiChoice(data);
}

/** The server refused what the choice, as read here, allows: it is another one now, or a random check opened. */
export function readChoiceAgain(queryClient: QueryClient, projectId: string) {
  void queryClient.invalidateQueries({queryKey: screeningKeys.config(projectId)});
}

/**
 * The list by AI match. `isFirst`: AI first is the choice, and the list is used here. The answer queue
 * takes it from the cache, and drops it there with the choice. While the AI reads it is read again.
 */
export function useAiOrder(projectId: string, isFirst: boolean) {
  const queryClient = useQueryClient();
  const isActive = useViewActive();
  const {data, isError, isLoading, refetch} = useQuery({
    queryKey: screeningKeys.aiOrder(projectId),
    // The cache has another choice before the screens have drawn it.
    enabled: () => {
      const config = queryClient.getQueryData<ScreeningConfigRead>(screeningKeys.config(projectId));
      return isFirst && isActive && (config === undefined || aiChoice(config) === 'first');
    },
    staleTime: ORDER_FRESH_MS,
    gcTime: Infinity,
    retry: retryOnce,
    refetchInterval: ({state: {error}}) => {
      const progress = queryClient.getQueryData<ScreeningAiProgressRead>(screeningKeys.aiProgress(projectId));
      return progress?.state === 'reading' && !isRefused(error) ? ORDER_POLL_MS : false;
    },
    queryFn: async (): Promise<ScreeningAiOrderRead> => {
      const result = await fetchAiOrder(projectId);
      if (result.ok) return result.data;
      const {error} = result;
      if (isMoved(error)) readChoiceAgain(queryClient, projectId);
      throw error;
    },
  });
  return {
    data: isFirst ? data : undefined,
    /** The first one is on its way. */
    isLoading: isFirst && isLoading,
    /** There is none: records come in the usual order. */
    isMissing: isFirst && isError && data === undefined,
    refetch,
  };
}

/** One record of a list. `answer` says where its answer stands: with another one its result is another. */
export interface AiResultRecord {
  id: string;
  answer: string;
}

const tagOf = ({id, answer}: AiResultRecord) => `${id}:${answer}`;

/** The results of the rows on the screen, at most 100, in one request. */
export function useAiResults(
  projectId: string,
  records: readonly AiResultRecord[],
  isShown: boolean,
): ReadonlyMap<string, ScreeningAiResultRead> {
  const tags = records.map(tagOf);
  const choice = useAiChoice(projectId);
  const isActive = useViewActive();
  const {data} = useQuery({
    queryKey: screeningKeys.aiResults(projectId, choice, tags),
    enabled: isShown && isActive && records.length > 0,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    // The rows that stay keep their result while the others are read; the tag drops what is no longer true.
    placeholderData: (previous, query) => (query?.queryKey.includes(choice) ? previous : undefined),
    queryFn: async () => {
      const result = await fetchAiResults(projectId, records.map(({id}) => id));
      if (!result.ok) throw result.error;
      const byId = new Map(result.data.map((one) => [one.assignment_id, one]));
      return records.flatMap((record) => {
        const one = byId.get(record.id);
        return one ? [{tag: tagOf(record), result: one}] : [];
      });
    },
  });
  if (!isShown || !data) return new Map();
  return new Map(data.filter(({tag}) => tags.includes(tag)).map(({result}) => [result.assignment_id, result]));
}

/** The excluded records in which the AI found nothing against: for To resolve, and for its number in the header. */
export function useAiDifferences(projectId: string, isShown: boolean) {
  const isActive = useViewActive();
  const {data, isError, isLoading, refetch} = useQuery({
    queryKey: screeningKeys.aiDifferences(projectId),
    enabled: isShown && isActive,
    refetchOnWindowFocus: false,
    gcTime: 0,
    retry: false,
    queryFn: async (): Promise<ScreeningAiDifferenceRead[]> => {
      const result = await fetchAiDifferences(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  // A read that is off still holds what it last gave.
  return {data: isShown ? data : undefined, isError: isShown && isError, isLoading, refetch};
}

interface AiFindingsPlace {
  projectId: string;
  /** The open record; null while there is none. */
  assignmentId: string | null;
  /** Where the person's answer on it stands; null before they answered. */
  answer: string | null;
  /** Criteria is open, where they show. */
  isOpen: boolean;
  /** The person asked for them before answering, on this record. */
  showNow: boolean;
  /** AI first: they come before the answer, without being asked for. */
  isFirst: boolean;
}

/** What the AI found in the open record. Nothing is asked for before an answer, unless the person asks or AI first is the choice. */
export function useAiFindings({projectId, assignmentId, answer, isOpen, showNow, isFirst}: AiFindingsPlace) {
  const queryClient = useQueryClient();
  const choice = useAiChoice(projectId);
  const isActive = useViewActive();
  const isEarly = answer === null;
  const mayAsk = !isEarly || showNow || isFirst;
  const record = assignmentId !== null && isOpen && isActive && mayAsk ? {id: assignmentId, answer: answer ?? ''} : null;
  return useQuery({
    // Without a place it names no record, so nothing of the last one is there.
    queryKey: screeningKeys.aiFindings(choice, record && tagOf(record)),
    enabled: record !== null,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async (): Promise<ScreeningAiFindingsRead> => {
      const result = await fetchAiFindings(record!.id, isEarly && !isFirst);
      if (!result.ok) {
        if (isMoved(result.error)) readChoiceAgain(queryClient, projectId);
        throw result.error;
      }
      if (isEarly && isFirst && result.data.state === 'hidden') readChoiceAgain(queryClient, projectId);
      return result.data;
    },
  });
}
