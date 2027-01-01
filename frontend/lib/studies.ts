/** Pure helpers over the studies read; no I/O. */
import type {OverlapFlagRead, StudyRead, StudyReportRead} from '@/services/studiesService';
import type {LibraryArticle} from '@/lib/libraryArticle';

export const liveReports = (study: StudyRead): StudyReportRead[] =>
  study.reports.filter((report) => report.removed_at === null);

export const reversedReports = (study: StudyRead): StudyReportRead[] =>
  study.reports.filter((report) => report.removed_at !== null);

/**
 * The study to show for a report: the one it is linked to now, else the latest one it was
 * reversed from (its history), else null.
 */
export function studyOfArticle(
  studies: StudyRead[],
  articleId: string,
): {study: StudyRead; live: boolean} | null {
  const live = studies.find((study) => liveReports(study).some((report) => report.article_id === articleId));
  if (live) return {study: live, live: true};
  const past = [...studies]
    .reverse()
    .find((study) => reversedReports(study).some((report) => report.article_id === articleId));
  return past ? {study: past, live: false} : null;
}

export const MAX_SEARCH_RESULTS = 50;

/**
 * Client-side candidate search over the cached library: title, authors, DOI, PMID. The
 * caller excludes the current report and the removed duplicates; the cap applies after.
 */
export function searchReports(articles: LibraryArticle[], query: string, excludeIds: ReadonlySet<string>): LibraryArticle[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  const matches = (article: LibraryArticle) =>
    [article.title, article.doi, article.pmid, ...(article.authors ?? [])].some((field) =>
      field?.toLowerCase().includes(needle),
    );
  return articles.filter((article) => !excludeIds.has(article.id) && matches(article)).slice(0, MAX_SEARCH_RESULTS);
}

export const primaryOf = (study: StudyRead): StudyReportRead | undefined =>
  liveReports(study).find((report) => report.role === 'primary');

/** Each article with a live link, mapped to the label of its study (the server refuses a second link). */
export function linkedStudyLabels(studies: StudyRead[]): Map<string, string> {
  return new Map(
    studies.flatMap((study) => liveReports(study).map((report) => [report.article_id, study.label] as const)),
  );
}

/** What the compare table reads of a report. */
export interface ReportIdentity {
  id: string;
  title: string;
  /** null when the authors are not loaded (a study link carries none), as opposed to none. */
  authors: string[] | null;
  year: number | null;
  doi: string | null;
  pmid: string | null;
}

export const identityOfArticle = (article: LibraryArticle): ReportIdentity => ({
  id: article.id,
  title: article.title,
  authors: article.authors ?? [],
  year: article.publication_year,
  doi: article.doi,
  pmid: article.pmid,
});

/** A study link carries no authors: they are unknown, not empty. */
export const identityOfReport = (report: StudyReportRead): ReportIdentity => ({
  id: report.article_id,
  title: report.title,
  authors: null,
  year: report.publication_year,
  doi: report.doi,
  pmid: report.pmid,
});

/** The flags that name the report on either side of the pair. */
export const flagsOfArticle = (flags: OverlapFlagRead[], articleId: string): OverlapFlagRead[] =>
  flags.filter((flag) => flag.article_a === articleId || flag.article_b === articleId);
