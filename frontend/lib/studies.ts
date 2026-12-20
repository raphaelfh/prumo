/** Pure helpers over the studies read; no I/O. */
import type {StudyRead, StudyReportRead} from '@/services/studiesService';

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
