/**
 * Related publications. The read sits under `screeningKeys.project`, so the existing
 * `invalidateScreening` refreshes it too; the writes here invalidate exactly the studies
 * read and the PRISMA counts (`invalidateStudies`).
 */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import type {ApiError} from '@/integrations/api/client';
import {invalidateStudies, screeningKeys} from '@/lib/query-keys/screening';
import {
  deleteStudyReport,
  fetchStudies,
  patchOverlapFlag,
  postOverlapFlag,
  postStudy,
  postStudyReport,
  putReconciliation,
  type OverlapFlagCreate,
  type OverlapFlagRead,
  type OverlapFlagStatusWrite,
  type ReconciliationRead,
  type StudiesRead,
  type StudyCreate,
  type StudyRead,
  type StudyReportWrite,
} from '@/services/studiesService';

export function useStudies(projectId: string) {
  return useQuery<StudiesRead, Error>({
    queryKey: screeningKeys.studies(projectId),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchStudies(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** A new study with its first reports. */
export function useCreateStudy(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<StudyRead, ApiError, StudyCreate>({
    mutationFn: async (body) => {
      const result = await postStudy(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // A refusal means the links moved under the caller: refetch on failure too.
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}

/** One more report for an existing study. */
export function useLinkReport(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<StudyRead, ApiError, {studyId: string; body: StudyReportWrite}>({
    mutationFn: async ({studyId, body}) => {
      const result = await postStudyReport(projectId, studyId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}

/** Reverse one link; the row stays in the history. */
export function useReverseReport(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<StudyRead, ApiError, {studyId: string; articleId: string}>({
    mutationFn: async ({studyId, articleId}) => {
      const result = await deleteStudyReport(projectId, studyId, articleId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}

/** Flag a suspected shared dataset. A flag merges and counts nothing. */
export function useCreateFlag(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<OverlapFlagRead, ApiError, OverlapFlagCreate>({
    mutationFn: async (body) => {
      const result = await postOverlapFlag(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}

/** Decide (or re-open) a flag. */
export function useSetFlagStatus(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<OverlapFlagRead, ApiError, {flagId: string; status: OverlapFlagStatusWrite['status']}>({
    mutationFn: async ({flagId, status}) => {
      const result = await patchOverlapFlag(projectId, flagId, {status});
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}

/** Verify (`true`) or withdraw (`false`) the study links; the PRISMA counts and the studies read refetch. */
export function useSetReconciliation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<ReconciliationRead, ApiError, boolean>({
    mutationFn: async (reconciled) => {
      const result = await putReconciliation(projectId, {reconciled});
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}
