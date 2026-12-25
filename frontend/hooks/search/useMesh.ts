/** The two MeSH lookups of the strategy, sent on a press or Enter only. */
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import type {ErrorResult} from '@/lib/error-utils';
import {readMeshHeading, searchMeshHeadings} from '@/services/strategyService';

async function unwrap<T>(answer: Promise<ErrorResult<T>>): Promise<T> {
  const result = await answer;
  if (!result.ok) throw result.error;
  return result.data;
}

/** The headings that contain a text of three characters or more. */
export function useFindHeadings(projectId: string) {
  return useSingleFlightMutation({
    mutationFn: (text: string) => unwrap(searchMeshHeadings(projectId, text)),
  });
}

/** One heading by its name, with its synonyms. */
export function useMeshHeading(projectId: string) {
  return useSingleFlightMutation({
    mutationFn: (heading: string) => unwrap(readMeshHeading(projectId, heading)),
  });
}
