/** The test of a strategy's known articles: asked by a press, about the saved version. */
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {checkKnownArticles, type KnownArticlesRead} from '@/services/strategyService';

export interface KnownArticlesAsk {
  version: number;
  /** What the answer depends on, to tell when it is about an earlier strategy. */
  about: string;
}

export function useCheckKnownArticles(projectId: string) {
  return useSingleFlightMutation<KnownArticlesRead, KnownArticlesAsk>({
    mutationFn: async ({version}) => {
      const result = await checkKnownArticles(projectId, version);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
