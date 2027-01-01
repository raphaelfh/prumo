/**
 * The two reads of the Articles page: the list itself, and the columns it leaves out.
 */
import type {Article} from '@/types/article';

/** What the Articles page holds of every article: what its list shows, sorts and filters by as it opens. */
export const LIBRARY_COLUMNS = [
  'id', 'title', 'authors', 'publication_year', 'journal_title', 'doi', 'pmid', 'pmcid',
  'keywords', 'ingestion_source', 'sync_state', 'created_at',
] as const satisfies readonly (keyof Article)[];

export type LibraryArticle = Pick<Article, (typeof LIBRARY_COLUMNS)[number]>;

/** A column the list leaves out, read for all articles once it is shown or searched. */
export type ArticleExtraColumn = Exclude<keyof Article, keyof LibraryArticle>;

export type ArticleExtras = Partial<Pick<Article, ArticleExtraColumn>> & {id: string};

export const isLibraryColumn = (column: string): column is keyof LibraryArticle =>
  (LIBRARY_COLUMNS as readonly string[]).includes(column);
