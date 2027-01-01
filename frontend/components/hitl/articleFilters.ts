/**
 * What the article list can be filtered and sorted by, and the two pure steps
 * that do it. The fields and words; the table renders them.
 */
import type {FilterFieldConfig, FilterValues} from '@/components/shared/list';
import type {ArticleStanding} from '@/hooks/hitl/useArticleStatuses';
import {t} from '@/lib/copy';
import {statusRank, type ArticleStatus} from '@/lib/hitl/articleStatus';
import type {ArticleListItem} from '@/services/articlesService';
import {statusLabel} from './ArticleStatusMark';

export type SortField = 'title' | 'publication_year' | 'status' | 'created_at';
export type SortDirection = 'asc' | 'desc';
export type StandingOf = (articleId: string) => ArticleStanding;

export const filterFields = (statuses: readonly ArticleStatus[]): FilterFieldConfig[] => [
  {
    id: 'status',
    label: t('extraction', 'tableColumnStatus'),
    type: 'categorical',
    options: statuses.map((status) => ({value: status, label: statusLabel(status)})),
  },
  {
    id: 'publication_year',
    label: t('extraction', 'tableColumnYear'),
    type: 'numericRange',
    minBound: 1990,
    maxBound: new Date().getFullYear(),
    step: 1,
  },
  {
    id: 'title',
    label: t('extraction', 'tableColumnTitle'),
    type: 'text',
    placeholder: t('extraction', 'tableSearchTitle'),
  },
  {
    id: 'authors',
    label: t('extraction', 'tableColumnAuthors'),
    type: 'text',
    placeholder: t('extraction', 'tableSearchAuthor'),
  },
];

export const INITIAL_FILTERS: FilterValues = {
  status: [],
  publication_year: {},
  title: '',
  authors: '',
};

export const SORT_OPTIONS: {value: SortField; label: string}[] = [
  {value: 'title', label: t('extraction', 'tableColumnTitle')},
  {value: 'publication_year', label: t('extraction', 'tableColumnYear')},
  {value: 'status', label: t('extraction', 'tableColumnStatus')},
  {value: 'created_at', label: t('extraction', 'tableColumnCreatedAt')},
];

const holds = (text: string | null | undefined, part: string) => text?.toLowerCase().includes(part) ?? false;

export function filterArticles(
  articles: ArticleListItem[], search: string, filters: FilterValues, standingOf: StandingOf,
): ArticleListItem[] {
  const anywhere = search.toLowerCase();
  const title = ((filters.title as string | undefined) ?? '').trim().toLowerCase();
  const author = ((filters.authors as string | undefined) ?? '').trim().toLowerCase();
  const statuses = (filters.status as string[] | undefined) ?? [];
  const {min, max} = (filters.publication_year as {min?: number; max?: number} | undefined) ?? {};
  const byAuthor = (article: ArticleListItem, part: string) => article.authors?.some((a) => holds(a, part)) ?? false;
  return articles.filter((article) => {
    const year = article.publication_year;
    if (anywhere && !holds(article.title, anywhere) && !byAuthor(article, anywhere) && !holds(year?.toString(), anywhere)) {
      return false;
    }
    if (title && !holds(article.title, title)) return false;
    if (author && !byAuthor(article, author)) return false;
    if (statuses.length > 0 && !statuses.includes(standingOf(article.id).status)) return false;
    // An article without a year stays: the filter cannot say it is outside the range.
    if (year != null && ((min != null && year < min) || (max != null && year > max))) return false;
    return true;
  });
}

export function sortArticles(
  articles: ArticleListItem[], field: SortField, direction: SortDirection, standingOf: StandingOf,
): ArticleListItem[] {
  const keyOf = (article: ArticleListItem): number | string => {
    if (field === 'title') return article.title?.toLowerCase() ?? '';
    if (field === 'publication_year') return article.publication_year ?? 0;
    if (field === 'created_at') return new Date(article.created_at).getTime();
    const {status, percent} = standingOf(article.id);
    return statusRank(status, percent);
  };
  const sign = direction === 'asc' ? 1 : -1;
  // Each key once: a comparison reads it some twelve times over thousands of rows.
  return articles
    .map((article) => ({article, key: keyOf(article)}))
    .sort((a, b) => (a.key < b.key ? -sign : a.key > b.key ? sign : 0))
    .map(({article}) => article);
}
