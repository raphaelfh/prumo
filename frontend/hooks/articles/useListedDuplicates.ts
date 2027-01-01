/**
 * The removed duplicates that the Articles list leaves out, for every member, whatever their role:
 * from the phase-less records read, which the chips of the rows share, so the two never disagree.
 *
 * The check that follows an import removes copies after the import has ended. While the list is open the
 * Overview read says whether a check is on its way, and polls until it ends. Once it has ended, or the
 * number of removed duplicates has changed, every screening read is asked for again. Both are read again
 * each time the list is opened: the page stays mounted while another section is shown.
 */
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';

import {projectOverviewQueryOptions} from '@/hooks/project/useProjectOverview';
import {articleRecordsQueryOptions} from '@/hooks/screening/useArticleScreeningStages';
import {invalidateScreening} from '@/lib/query-keys/screening';
import type {ScreeningRecordsRead} from '@/services/screeningService';

const removedIds = (read: ScreeningRecordsRead) => read.removed_duplicate_ids;

/** `ids` is null when they could not be read; `isPending` until the first read ends. */
export function useListedDuplicates(projectId: string, open: boolean): {ids: string[] | null; isPending: boolean} {
  const queryClient = useQueryClient();
  const whileOpen = {enabled: open && Boolean(projectId), staleTime: 0};
  const {data: ids, isPending} = useQuery({
    ...articleRecordsQueryOptions(projectId),
    ...whileOpen,
    select: removedIds,
  });
  const {data: overview} = useQuery({...projectOverviewQueryOptions(projectId), ...whileOpen});

  const checking = overview?.references.checking_duplicates ?? false;
  const removed = overview?.references.removed_duplicates;
  const seen = useRef<{projectId: string; checking: boolean; removed: number} | null>(null);
  useEffect(() => {
    if (!open || removed === undefined) return;
    const before = seen.current;
    seen.current = {projectId, checking, removed};
    if (before?.projectId !== projectId || checking) return;
    if (before.checking || before.removed !== removed) void invalidateScreening(queryClient, projectId);
  }, [open, projectId, checking, removed, queryClient]);

  return {ids: ids ?? null, isPending};
}
