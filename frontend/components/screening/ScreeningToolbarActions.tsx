/**
 * What a phase's page offers beside its records: the way to the included reports, and "Export excluded reports"
 * (every member). Which ones render is the caller's call.
 */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {t} from '@/lib/copy';
import {excludedReportsCsv} from '@/lib/screening/records';
import type {ScreeningRecordRow} from '@/services/screeningService';

import {downloadCsv} from './RecordBulkBar';

/** Screening's way into the work: Extraction on the included reports, shown only when there are some. */
export function OpenIncludedReportsLink({projectId}: {projectId: string}) {
  const included = useArticleScopeQuery(projectId, 'included');
  if (!included.data || included.data.screening === 'unconfigured' || included.data.count === 0) return null;
  return (
    <Button asChild variant="outline" size="sm" className="shrink-0">
      <Link to={`/projects/${projectId}?tab=extraction&scope=included`}>{t('scope', 'openIncluded')}</Link>
    </Button>
  );
}

/** Every excluded full-text report with its reason, whatever the view, search or selection. */
export function ExportExcludedReportsButton({rows}: {rows: ScreeningRecordRow[]}) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0"
      onClick={() => downloadCsv(excludedReportsCsv(rows), 'excluded-reports.csv')}
    >
      {t('screening', 'exportExcludedReports')}
    </Button>
  );
}
