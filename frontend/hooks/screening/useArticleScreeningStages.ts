/**
 * Every article's screening stage for the Articles list: ONE phase-less
 * records read shared by every chip through the cache, never one request per
 * row. It reads `screeningKeys.records(projectId)` (the phase-less key), so
 * `invalidateScreening` refetches it after an article write or a decision. The
 * cache holds the read as the server sent it, because the answer queue writes
 * every saved answer into each read under that key.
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
import {queryOptions, useQuery} from '@tanstack/react-query';

import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {articleScreeningStage, type ArticleStage} from '@/lib/screening/articleStage';
import {hasFullTextStep, whoDecides} from '@/lib/screening/home';
import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchScreeningRecords, type ScreeningRecordRow, type ScreeningRecordsRead} from '@/services/screeningService';

const STALE_TIME_MS = 30_000;

type Stages = {rows: ReadonlyMap<string, ScreeningRecordRow>; removed: ReadonlySet<string>};

/** One index of each read, whatever the number of chips that ask for it. */
const indexed = new WeakMap<ScreeningRecordsRead, Stages>();

function toStages(read: ScreeningRecordsRead): Stages {
  let stages = indexed.get(read);
  if (!stages) {
    stages = {
      rows: new Map(read.rows.map((row) => [row.article_id, row])),
      removed: new Set(read.removed_duplicate_ids),
    };
    indexed.set(read, stages);
  }
  return stages;
}

/** The one phase-less read, which every member may ask for. */
export function articleRecordsQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: screeningKeys.records(projectId),
    retry: false,
    queryFn: async () => {
      const result = await fetchScreeningRecords(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useArticleScreeningStages(projectId: string): {stageOf(articleId: string): ArticleStage | null} {
  const {data: config} = useQuery({
    ...screeningConfigQueryOptions(projectId),
    staleTime: STALE_TIME_MS,
    retryOnMount: false,
  });
  const configured = config !== undefined && whoDecides(config).title_abstract !== null;

  const {data} = useQuery({
    ...articleRecordsQueryOptions(projectId),
    enabled: Boolean(projectId),
    staleTime: STALE_TIME_MS,
    retryOnMount: false,
    select: toStages,
    // `select` gives a Map and a Set, which structural sharing cannot compare.
    structuralSharing: false,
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
