/**
 * The workspace toolbar's actions: "Export excluded reports" (every member, full
 * text), the "Missing PDFs (n)" shortcut (full text) and "Start screening" (a
 * reviewer with records left). Which ones render is the workspace's call.
 */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {t} from '@/lib/copy';
import {excludedReportsCsv} from '@/lib/screening/records';
import type {ScreeningRecordRow} from '@/services/screeningService';

import {downloadCsv} from './ScreeningRecordTable';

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

/** Opens the first To screen record in queue order, panel maximized. */
export function StartScreeningButton({disabled = false, onStart}: {disabled?: boolean; onStart: () => void}) {
  return (
    <Button size="sm" className="shrink-0" onClick={onStart} disabled={disabled}>
      {t('screening', 'startScreening')}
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

/** Filters the full-text list to the reports without a PDF; the count is over every row. */
export function MissingPdfsShortcut({count, active, onToggle}: {count: number; active: boolean; onToggle: () => void}) {
  return (
    <Button
      variant={active ? 'secondary' : 'outline'}
      size="sm"
      className="shrink-0"
      aria-pressed={active}
      onClick={onToggle}
    >
      {t('screening', 'missingPdfsShortcut').replace('{{n}}', String(count))}
    </Button>
  );
}
