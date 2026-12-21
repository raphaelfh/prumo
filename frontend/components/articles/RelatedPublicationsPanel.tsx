/**
 * The Related view of the article panel: the study this report belongs to, its other
 * reports with role and justification, and the history of reversed links. Every project
 * member reads it. Related publications are not duplicates: both reports stay live.
 */
import {Unlink} from 'lucide-react';
import {useState} from 'react';

import {LinkRelatedReportDialog} from '@/components/articles/LinkRelatedReportDialog';
import {OverlapFlagsSection} from '@/components/articles/OverlapFlagsSection';
import {ReverseLinkDialog} from '@/components/articles/ReverseLinkDialog';
import {ErrorState} from '@/components/patterns/ErrorState';
import {IconButton} from '@/components/patterns/IconButton';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useStudies} from '@/hooks/screening/useStudies';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {
  identityOfArticle,
  identityOfReport,
  linkedStudyLabels,
  liveReports,
  reversedReports,
  studyOfArticle,
  type ReportIdentity,
} from '@/lib/studies';
import type {StudyReportRead} from '@/services/studiesService';

const fill = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{{${key}}}`, value), template);

function PanelSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={t('studies', 'loadingLabel')}
      className="flex flex-col gap-3 p-4"
    >
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

interface ReportItemProps {
  report: StudyReportRead;
  isThis: boolean;
  /** Set for a manager on a report that is not this one: opens the reverse confirmation. */
  onReverse?: () => void;
}

function ReportItem({report, isThis, onReverse}: ReportItemProps) {
  const who = report.created_by_name ?? t('studies', 'unknownUser');
  const meta = [report.journal_title, report.publication_year, report.doi, report.pmid && `PMID ${report.pmid}`]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="flex flex-col gap-1 rounded-md border border-border/50 p-3">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-medium text-foreground">{report.title || t('studies', 'untitled')}</span>
        <span className="flex shrink-0 items-center gap-1">
          {isThis && <Badge variant="outline">{t('studies', 'thisReport')}</Badge>}
          <Badge variant={report.role === 'primary' ? 'default' : 'secondary'}>
            {report.role === 'primary' ? t('studies', 'rolePrimary') : t('studies', 'roleSecondary')}
          </Badge>
          {onReverse && (
            <IconButton
              size="icon-xs"
              label={fill(t('studies', 'reverseAction'), {title: report.title || t('studies', 'untitled')})}
              icon={<Unlink className="h-3.5 w-3.5" strokeWidth={1.5} />}
              onClick={onReverse}
            />
          )}
        </span>
      </div>
      {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
      <p className="text-[13px] text-foreground">{report.justification}</p>
      <p className="text-xs text-muted-foreground">
        {fill(t('studies', 'linkedBy'), {name: who, date: formatCalendarDate(report.created_at)})}
      </p>
    </li>
  );
}

export function RelatedPublicationsPanel({projectId, articleId}: {projectId: string; articleId: string}) {
  const query = useStudies(projectId);
  const {isManager, loading: roleLoading} = useProjectMemberRole(projectId);
  const library = useLibraryArticlesQuery(projectId);
  const [linking, setLinking] = useState(false);
  const [reversing, setReversing] = useState<StudyReportRead | null>(null);

  if (query.isPending) return <PanelSkeleton />;
  if (query.isError) {
    return (
      <ErrorState
        title={t('studies', 'loadErrorTitle')}
        message={t('studies', 'loadErrorMessage')}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const found = studyOfArticle(query.data.studies, articleId);
  const history = found ? reversedReports(found.study) : [];
  const fromLibrary = library.data?.find((article) => article.id === articleId);
  const fromStudy = found?.study.reports.find((report) => report.article_id === articleId);
  const current: ReportIdentity = fromLibrary
    ? identityOfArticle(fromLibrary)
    : fromStudy
      ? identityOfReport(fromStudy)
      : {id: articleId, title: '', authors: null, year: null, doi: null, pmid: null};

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4" data-testid="related-publications">
      {found?.live ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-foreground">{found.study.label}</h3>
          <ul aria-label={t('studies', 'reportsHeading')} className="flex flex-col gap-2">
            {liveReports(found.study).map((report) => (
              <ReportItem
                key={report.article_id}
                report={report}
                isThis={report.article_id === articleId}
                onReverse={isManager && report.article_id !== articleId ? () => setReversing(report) : undefined}
              />
            ))}
          </ul>
          {found.study.hidden_reports > 0 && (
            <p className="text-xs text-muted-foreground">
              {fill(t('studies', found.study.hidden_reports === 1 ? 'hiddenReportsOne' : 'hiddenReportsMany'), {
                n: String(found.study.hidden_reports),
              })}
            </p>
          )}
        </section>
      ) : (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold text-foreground">{t('studies', 'emptyTitle')}</h3>
          <p className="max-w-sm text-[13px] text-muted-foreground">{t('studies', 'emptyBody')}</p>
        </div>
      )}

      {isManager ? (
        <Button type="button" variant="outline" className="self-start" onClick={() => setLinking(true)}>
          {t('studies', 'linkAction')}
        </Button>
      ) : (
        !roleLoading && <p className="text-xs text-muted-foreground">{t('studies', 'managersOnly')}</p>
      )}
      {linking && (
        <LinkRelatedReportDialog
          projectId={projectId}
          current={current}
          study={found?.live ? found.study : null}
          linkedLabels={linkedStudyLabels(query.data.studies)}
          open
          onOpenChange={setLinking}
        />
      )}

      {reversing && found && (
        <ReverseLinkDialog
          projectId={projectId}
          studyId={found.study.id}
          articleId={reversing.article_id}
          title={reversing.title}
          onOpenChange={(open) => !open && setReversing(null)}
        />
      )}

      {found && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t('studies', 'historyHeading')}</h3>
          {history.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">{t('studies', 'historyEmpty')}</p>
          ) : (
            <ul aria-label={t('studies', 'historyHeading')} className="flex flex-col gap-2">
              {history.map((report) => (
                <li key={`${report.article_id}-${report.removed_at}`} className="flex flex-col gap-0.5">
                  <span className="text-[13px] text-foreground">{report.title || t('studies', 'untitled')}</span>
                  <span className="text-xs text-muted-foreground">
                    {fill(t('studies', 'reversedBy'), {
                      name: report.removed_by_name ?? t('studies', 'unknownUser'),
                      date: formatCalendarDate(report.removed_at as string),
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <OverlapFlagsSection
        projectId={projectId}
        articleId={articleId}
        flags={query.data.overlap_flags}
        isManager={isManager}
      />
    </div>
  );
}
