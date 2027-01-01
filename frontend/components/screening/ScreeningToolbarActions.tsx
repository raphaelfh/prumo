/**
 * What a phase's page offers beside its records: the way to the included reports, and "Export excluded reports"
 * (every member). Which ones render is the caller's call.
 */
import {GuardedLink} from '@/components/layout/GuardedLink';
import {Button} from '@/components/ui/button';
import {useProject} from '@/contexts/ProjectContext';
import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {t} from '@/lib/copy';
import {downloadCsv} from '@/lib/download';
import {projectFileName} from '@/lib/projectSlug';
import {excludedReportsCsv} from '@/lib/screening/records';
import type {ScreeningRecordRow} from '@/services/screeningService';


/** Screening's way into the work: Extraction on the included reports, shown only when there are some. */
export function OpenIncludedReportsLink({projectId}: {projectId: string}) {
  const included = useArticleScopeQuery(projectId, 'included');
  if (!included.data || included.data.screening === 'unconfigured' || included.data.count === 0) return null;
  return (
    <Button asChild variant="outline" size="sm" className="shrink-0">
      <GuardedLink to={`/projects/${projectId}?tab=extraction&scope=included`}>{t('scope', 'openIncluded')}</GuardedLink>
    </Button>
  );
}

/** Every excluded full-text report with its reason, whatever the view, search or selection. */
export function ExportExcludedReportsButton({rows}: {rows: ScreeningRecordRow[]}) {
  const {project} = useProject();
  return (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0"
      onClick={() => downloadCsv(excludedReportsCsv(rows), projectFileName(project?.name, 'excluded-reports.csv'))}
    >
      {t('screening', 'exportExcludedReports')}
    </Button>
  );
}
