/**
 * An article as the form holds it and as the database stores it, both ways, and what a person changed
 * between the two: a save sends that and nothing else, so it never puts back a field that a colleague
 * changed meanwhile.
 */
import {authorsFromRows, rowsFromAuthorsArray, type AuthorFormRow} from '@/lib/articleAuthors';
import {normalizeArticleKeywordsForSave} from '@/lib/articleKeywords';
import {t} from '@/lib/copy';

const TEXT_FIELDS = [
  'abstract',
  'journal_title',
  'journal_issn',
  'journal_eissn',
  'journal_publisher',
  'volume',
  'issue',
  'pages',
  'doi',
  'pmid',
  'pmcid',
  'arxiv_id',
  'pii',
  'url_landing',
  'url_pdf',
  'language',
  'article_type',
  'publication_status',
  'study_design',
  'conflicts_of_interest',
  'data_availability',
  'license',
] as const;
const DATE_FIELDS = ['publication_year', 'publication_month', 'publication_day'] as const;

type TextField = (typeof TEXT_FIELDS)[number];
type DateField = (typeof DATE_FIELDS)[number];

/** The columns that the form writes. */
export type ArticleColumns = Record<TextField, string | null> &
  Record<DateField, number | null> & {
    title: string;
    authors: string[] | null;
    keywords: string[] | null;
    mesh_terms: string[] | null;
    open_access: boolean | null;
  };
export type ArticleField = keyof ArticleColumns;

/** What the boxes of the form hold; the authors have rows of their own. */
export type ArticleFormData = Record<TextField | DateField | 'title' | 'mesh_terms', string> & {
  keywords: string[];
  open_access: boolean;
};

const mapped = <K extends string, V>(keys: readonly K[], value: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, V>;

export const formOf = (stored: ArticleColumns): ArticleFormData => ({
  ...mapped(TEXT_FIELDS, (key) => stored[key] ?? ''),
  ...mapped(DATE_FIELDS, (key) => stored[key]?.toString() ?? ''),
  title: stored.title,
  mesh_terms: stored.mesh_terms?.join(', ') ?? '',
  keywords: (stored.keywords ?? []).map((keyword) => keyword.trim()).filter(Boolean),
  open_access: stored.open_access ?? false,
});

export const EMPTY_FORM: ArticleFormData = {
  ...mapped(TEXT_FIELDS, () => ''),
  ...mapped(DATE_FIELDS, () => ''),
  title: '',
  mesh_terms: '',
  keywords: [],
  open_access: false,
  article_type: 'journalArticle',
};

const numberOf = (typed: string): number | null => {
  const number = parseInt(typed.trim(), 10);
  return Number.isNaN(number) ? null : number;
};

export const columnsOf = (form: ArticleFormData, authors: AuthorFormRow[]): ArticleColumns => ({
  ...mapped(TEXT_FIELDS, (key) => form[key].trim() || null),
  ...mapped(DATE_FIELDS, (key) => numberOf(form[key])),
  title: form.title.trim(),
  authors: authorsFromRows(authors),
  mesh_terms: form.mesh_terms.trim() ? form.mesh_terms.split(',').map((term) => term.trim()) : null,
  keywords: normalizeArticleKeywordsForSave(form.keywords),
  open_access: form.open_access,
});

const text = (value: unknown) =>
  JSON.stringify(value === '' || value === false || (Array.isArray(value) && value.length === 0) ? null : (value ?? null));
export const sameValue = (one: unknown, other: unknown): boolean => text(one) === text(other);

/** What `sent` changes of `stored`. A value that only reads differently in the form is no change. */
export function changesOf(sent: ArticleColumns, stored: ArticleColumns): Partial<ArticleColumns> {
  const untouched = columnsOf(formOf(stored), rowsFromAuthorsArray(stored.authors));
  const changed = (Object.keys(sent) as ArticleField[]).filter((key) => !sameValue(sent[key], untouched[key]));
  return Object.fromEntries(changed.map((key) => [key, sent[key]]));
}

export const ARTICLE_FIELD_LABELS: Record<ArticleField, string> = {
  authors: t('articles', 'authors'),
  title: t('articles', 'listColTitle'),
  abstract: t('articles', 'abstract'),
  publication_year: t('articles', 'publicationYear'),
  publication_month: t('articles', 'publicationMonth'),
  publication_day: t('articles', 'publicationDay'),
  journal_title: t('articles', 'journalTitle'),
  journal_issn: t('articles', 'issnLabel'),
  journal_eissn: t('articles', 'formJournalEissn'),
  journal_publisher: t('articles', 'formJournalPublisher'),
  volume: t('articles', 'volume'),
  issue: t('articles', 'edition'),
  pages: t('articles', 'pages'),
  doi: t('articles', 'doi'),
  pmid: t('articles', 'pmid'),
  pmcid: t('articles', 'pmcidLabel'),
  arxiv_id: t('articles', 'arxivIdLabel'),
  pii: t('articles', 'piiLabel'),
  keywords: t('articles', 'keywords'),
  mesh_terms: t('articles', 'meshTermsLabel'),
  url_landing: t('articles', 'articleUrl'),
  url_pdf: t('articles', 'formPdfUrl'),
  language: t('articles', 'languageLabel'),
  article_type: t('articles', 'itemTypeLabel'),
  publication_status: t('articles', 'formPublicationStatus'),
  study_design: t('articles', 'studyDesignLabel'),
  conflicts_of_interest: t('articles', 'conflictsOfInterestLabel'),
  data_availability: t('articles', 'dataAvailabilityLabel'),
  open_access: t('articles', 'formOpenAccess'),
  license: t('articles', 'licenseLabel'),
};
