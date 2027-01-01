/**
 * Every article's screening stage for the Articles list: ONE phase-less
 * records read shared by every chip through the cache, never one request per
 * row. It reads `screeningKeys.records(projectId)` (the phase-less key), so
 * `invalidateScreening` refetches it after an article write or a decision.
 *
 * Deliberately not `refetchOnMount: 'always'` (unlike the screening reads):
 * each row mounts an observer, and 50 of them would refetch on every scroll.
 * A 30 s staleTime bounds drift instead. A failed read leaves every chip blank
 * (`toResult` already logged it) and stays failed until an invalidation
 * refetches it (`retryOnMount: false`, else every newly mounting chip would
 * re-request).
 *
 * Until somebody chose who decides, every record is "to screen" and no chip
 * says so; a removed duplicate is marked all the same, because duplicates are
 * found and removed before that choice.
 */
import {useQuery} from '@tanstack/react-query';

import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {articleScreeningStage, type ArticleStage} from '@/lib/screening/articleStage';
import {hasFullTextStep, whoDecides} from '@/lib/screening/home';
import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchScreeningRecords, type ScreeningRecordRow} from '@/services/screeningService';

const STALE_TIME_MS = 30_000;

type StagesData = {rows: Map<string, ScreeningRecordRow>; removed: Set<string>};

export function useArticleScreeningStages(projectId: string): {stageOf(articleId: string): ArticleStage | null} {
  const {data: config} = useQuery({
    ...screeningConfigQueryOptions(projectId),
    staleTime: STALE_TIME_MS,
    retryOnMount: false,
  });
  const configured = config !== undefined && whoDecides(config).title_abstract !== null;

  const {data} = useQuery({
    queryKey: screeningKeys.records(projectId),
    enabled: Boolean(projectId),
    staleTime: STALE_TIME_MS,
    retry: false,
    retryOnMount: false,
    // Rebuilding the Map/Set per fetch is the point; structural sharing would walk them for nothing.
    structuralSharing: false,
    queryFn: async (): Promise<StagesData> => {
      const result = await fetchScreeningRecords(projectId);
      if (!result.ok) throw result.error;
      return {
        rows: new Map(result.data.rows.map((row) => [row.article_id, row])),
        removed: new Set(result.data.removed_duplicate_ids),
      };
    },
  });

  const fullTextOn = config !== undefined && hasFullTextStep(config);
  return {
    stageOf(articleId) {
      if (!data) return null;
      return articleScreeningStage(configured ? data.rows.get(articleId) : undefined, {
        fullTextOn,
        isDuplicate: data.removed.has(articleId),
      });
    },
  };
}
