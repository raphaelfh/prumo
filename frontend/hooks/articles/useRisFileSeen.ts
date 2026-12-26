import {useQuery} from '@tanstack/react-query';

import {articleKeys} from '@/lib/query-keys/articles';
import {checkRisFile} from '@/services/articleImportService';

/**
 * When the project last imported the file with this hash, and the search it has.
 * Undefined until it is known: the check only informs, so its failure is silent.
 */
export function useRisFileSeen(projectId: string, sha256: string | null) {
  const {data, isError} = useQuery({
    queryKey: articleKeys.risSeen(projectId, sha256 ?? ''),
    queryFn: async () => {
      const result = await checkRisFile(projectId, sha256 ?? '');
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: sha256 !== null,
    retry: false,
    staleTime: 0,
  });
  return isError ? undefined : data;
}
