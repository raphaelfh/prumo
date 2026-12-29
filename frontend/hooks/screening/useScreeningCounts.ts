/**
 * How much waits for me in each of Screening's header views, from the reads the screens
 * share. A viewer answers nothing, so nothing is read for them.
 */
import {useQuery} from '@tanstack/react-query';

import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {screeningRecordsQueryOptions} from '@/hooks/screening/useScreeningRecords';
import {useAiDifferences} from '@/hooks/screening/useScreeningAi';
import {hasFullTextStep, isAiMatchOn} from '@/lib/screening/home';
import {inMyQueue, isReadOnly, secondLookRows} from '@/lib/screening/records';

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
  });
  const fullText = useQuery({
    ...screeningRecordsQueryOptions(projectId, 'full_text'),
    enabled: hasFullText,
  });
  // The request of the list: the number and the list say the same.
  const differences = useAiDifferences(projectId, counts && isAiMatchOn(config) && config.can_review);
  // A read that is off still gives what a list has cached.
  const titles = counts ? title.data?.rows : undefined;
  const texts = hasFullText ? fullText.data?.rows : undefined;
  return {
    title_abstract: titles?.filter(inMyQueue).length ?? 0,
    full_text: texts?.filter(inMyQueue).length ?? 0,
    second_look: secondLookRows(titles, texts, differences.data).length,
  };
}
