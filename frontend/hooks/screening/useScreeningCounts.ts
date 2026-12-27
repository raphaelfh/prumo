/**
 * How much waits for me in each of Screening's header views, from the reads the screens
 * share. A viewer answers nothing, so nothing is read for them.
 */
import {useQuery} from '@tanstack/react-query';

import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {screeningRecordsQueryOptions} from '@/hooks/screening/useScreeningRecords';
import {hasFullTextStep} from '@/lib/screening/home';
import {inMyQueue, isReadOnly} from '@/lib/screening/records';
import type {ScreeningRecordsRead} from '@/services/screeningService';

const countWaiting = ({rows}: ScreeningRecordsRead) => ({
  left: rows.filter(inMyQueue).length,
  conflicts: rows.filter((row) => row.status === 'conflict').length,
});
const NOTHING = {left: 0, conflicts: 0};

/** By the view's name in the address; 0 until read. */
export function useScreeningCounts(projectId: string, enabled: boolean) {
  const {data: config} = useQuery({
    ...screeningConfigQueryOptions(projectId),
    enabled: enabled && projectId !== '',
  });
  const counts = enabled && config !== undefined && !isReadOnly(config);
  const hasFullText = counts && hasFullTextStep(config);
  const title = useQuery({
    ...screeningRecordsQueryOptions(projectId, 'title_abstract'),
    enabled: counts,
    select: countWaiting,
  });
  const fullText = useQuery({
    ...screeningRecordsQueryOptions(projectId, 'full_text'),
    enabled: hasFullText,
    select: countWaiting,
  });
  // A read that is off still gives what a list has cached.
  const ofTitle = (counts && title.data) || NOTHING;
  const ofFullText = (hasFullText && fullText.data) || NOTHING;
  return {
    title_abstract: ofTitle.left,
    full_text: ofFullText.left,
    second_look: ofTitle.conflicts + ofFullText.conflicts,
  };
}
