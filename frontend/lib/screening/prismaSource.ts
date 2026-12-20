/** How an identification source reads in the PRISMA counts and the flow diagram. */
import {t} from '@/lib/copy';

type SourceKey = 'prismaSourcePubmed' | 'prismaSourceZotero' | 'prismaSourceRis' | 'prismaSourceManual';

const SOURCE_LABEL = new Map<string, SourceKey>([
  ['pubmed', 'prismaSourcePubmed'],
  ['zotero', 'prismaSourceZotero'],
  ['ris', 'prismaSourceRis'],
  ['manual', 'prismaSourceManual'],
]);

/** A known source by name; any other source as the server sent it. */
export function prismaSourceLabel(source: string): string {
  const key = SOURCE_LABEL.get(source);
  return key ? t('screening', key) : source;
}
