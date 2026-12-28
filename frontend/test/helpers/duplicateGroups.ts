/** Groups of copies as `GET /duplicates/groups` answers them. */
import type {DuplicateCopyRead, DuplicateGroupRead} from '@/services/duplicateGroupsService';

export function groupCopy(id: string, over: Partial<DuplicateCopyRead> = {}): DuplicateCopyRead {
  return {
    article_id: id,
    title: `Title ${id}`,
    authors: ['Smith J'],
    publication_year: 2020,
    journal_title: 'Lancet',
    doi: null,
    pmid: null,
    abstract: null,
    ingestion_source: 'PUBMED',
    has_pdf: false,
    work: null,
    selected: false,
    in_study: false,
    direct: true,
    match_label: null,
    joined_through: null,
    told_apart: null,
    ...over,
  };
}

export function group(keptId: string, others: (string | DuplicateCopyRead)[], version = `v-${keptId}`): DuplicateGroupRead {
  return {
    version,
    copies: [groupCopy(keptId), ...others.map((c) => (typeof c === 'string' ? groupCopy(c) : c))],
    more: 0,
  };
}
