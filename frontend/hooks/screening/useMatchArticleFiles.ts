/**
 * The match request of the batch PDF dialog. A POST that reads: nothing is
 * cached and nothing is invalidated.
 */
import {useMutation} from '@tanstack/react-query';

import {matchArticleFiles, type MatchFilesRequest, type MatchFilesResult} from '@/services/articleFileMatchService';

export function useMatchArticleFiles(projectId: string) {
  return useMutation<MatchFilesResult, Error, MatchFilesRequest>({
    mutationFn: async (request) => {
      const result = await matchArticleFiles(projectId, request);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
