/** How an identification source reads in the PRISMA counts and the flow diagram. */
import {t} from '@/lib/copy';
import {SEARCH_SOURCES, searchSourceLabel} from '@/lib/search/sources';

type SourceKey = 'prismaSourcePubmed' | 'prismaSourceZotero' | 'prismaSourceRis' | 'prismaSourceManual';

const SOURCE_LABEL = new Map<string, SourceKey>([
  ['pubmed', 'prismaSourcePubmed'],
  ['zotero', 'prismaSourceZotero'],
  ['ris', 'prismaSourceRis'],
  ['manual', 'prismaSourceManual'],
]);

/** A channel or a search source by name (`label` names an `other` one); any other source as the server sent it. */
export function prismaSourceLabel(source: string, label?: string | null): string {
  const key = SOURCE_LABEL.get(source);
  if (key) return t('screening', key);
  const searched = SEARCH_SOURCES.find((s) => s === source);
  return searched ? searchSourceLabel(searched, label) : source;
}
