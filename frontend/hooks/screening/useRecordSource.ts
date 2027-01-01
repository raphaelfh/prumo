/**
 * The source of an article, in the words of Counts, Methods, the search report and the diagram.
 * A file or a library that no search names tells only how the record came in, never where it was found.
 */
import {useQuery} from '@tanstack/react-query';

import {t} from '@/lib/copy';
import {screeningKeys} from '@/lib/query-keys/screening';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {fetchRecordSources} from '@/services/screeningService';

/** How a record came in where a search may have named its source since. */
const MAY_BE_NAMED = ['ris', 'zotero'];

/** By article, its source and how it came in (`null`: added by hand). */
export type RecordSourceOf = (articleId: string, ingestionSource: string | null | undefined) => string;

async function readNames(projectId: string): Promise<[articleId: string, name: string][]> {
  const result = await fetchRecordSources(projectId);
  if (!result.ok) throw result.error;
  return result.data.sources.flatMap(({source, label, article_ids: ids}) => {
    const name = prismaSourceLabel(source, label);
    return ids.map((id): [string, string] => [id, name]);
  });
}

const byArticle = (names: [string, string][]): ReadonlyMap<string, string> => new Map(names);

export function useRecordSource(projectId: string): RecordSourceOf {
  const {data: named} = useQuery({
    queryKey: screeningKeys.recordSources(projectId),
    enabled: Boolean(projectId),
    queryFn: () => readNames(projectId),
    select: byArticle,
    // Read with the list it labels: an import made elsewhere never reaches this cache.
    refetchOnMount: 'always',
  });
  return (articleId, ingestionSource) => {
    const name = named?.get(articleId);
    if (name) return name;
    const cameBy = (ingestionSource ?? 'manual').toLowerCase();
    // Not read, or not yet: to say that no source was recorded could be false.
    if (!named && MAY_BE_NAMED.includes(cameBy)) return t('screening', 'sourceUnread');
    return prismaSourceLabel(cameBy);
  };
}
