/**
 * Proposes a full-text report for each picked PDF from the DOI or PMID in its
 * metadata. A POST that only reads: nothing is stored.
 */
import {apiClient} from '@/integrations/api';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type MatchFilesRequest = components['schemas']['MatchFilesRequest'];
export type MatchFilesResult = components['schemas']['MatchFilesResult'];
export type FileMatchResult = components['schemas']['FileMatchResult'];

/** One proposal per file. 404 not a member, 403 viewer, 422 more than 200 files. */
export function matchArticleFiles(
  projectId: string,
  request: MatchFilesRequest,
): Promise<ErrorResult<MatchFilesResult>> {
  return toResult(
    () =>
      apiClient<MatchFilesResult>(`/api/v1/projects/${projectId}/articles/match-files`, {
        method: 'POST',
        body: request,
      }),
    'articleFileMatchService.matchArticleFiles',
  );
}
