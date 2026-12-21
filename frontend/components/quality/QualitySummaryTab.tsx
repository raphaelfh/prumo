/**
 * Quality > Summary: the finalized consensus judgments of the reports in scope
 * as a report-by-domain table, plus a traffic-light plot for the instruments
 * that have one. The server decides every tone and which overalls exist; the
 * client prints them. A tone is never carried by colour alone.
 */
import {useRef, type ReactNode} from 'react';
import {Download} from 'lucide-react';
import {Link} from 'react-router';

import {HITLActiveTemplateBar} from '@/components/hitl/HITLActiveTemplateBar';
import {ErrorState} from '@/components/patterns/ErrorState';
import {TrafficLightPlot} from '@/components/quality/TrafficLightPlot';
import {ScopedView} from '@/components/scope/ScopedView';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import type {ScopeSelection} from '@/hooks/shared/useScopeSelection';
import type {ProjectTemplate} from '@/hooks/hitl/useHITLProjectTemplates';
import {useQualitySummary} from '@/hooks/quality/useQualitySummary';
import {t} from '@/lib/copy';
import {triggerDownload} from '@/lib/download';
import {TONE_FILL, toneName, type Tone} from '@/lib/quality/tone';
import {serializeSvg, svgBlob} from '@/lib/reporting/exportFigure';
import type {ListScope} from '@/lib/scope';

const TONES: Tone[] = ['high', 'unclear', 'low', 'none'];

function Note({children}: {children: ReactNode}) {
  return <p className="px-4 py-12 text-center text-[13px] text-muted-foreground">{children}</p>;
}

function JudgmentCell({label, tone}: {label: string | null; tone: Tone}) {
  return (
    <td className="px-2 py-1">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block size-2 rounded-full" style={{backgroundColor: TONE_FILL[tone]}} />
        {label ?? '—'}
      </span>
    </td>
  );
}

interface BodyProps {
  projectId: string;
  scope: ListScope;
  templateId: string | null;
  isManager: boolean;
}

export function QualitySummaryBody({projectId, scope, templateId, isManager}: BodyProps) {
  const query = useQualitySummary(projectId, scope, templateId);
  const plotRef = useRef<HTMLDivElement>(null);

  if (query.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label={t('qa', 'summaryLoading')} className="space-y-2 p-2">
        <Skeleton className="h-6 w-72" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (query.isError) {
    return <ErrorState message={t('qa', 'summaryError')} onRetry={() => void query.refetch()} />;
  }

  const summary = query.data;
  if (summary.status === 'no_template') {
    return isManager ? (
      <Note>
        {t('qa', 'summaryNoTemplateManager')}{' '}
        <Link className="underline" to={`/projects/${projectId}?tab=quality&qaTab=configuration`}>
          {t('qa', 'summaryOpenConfiguration')}
        </Link>
      </Note>
    ) : (
      <Note>{t('qa', 'summaryNoTemplate')}</Note>
    );
  }
  if (summary.status === 'no_reports') return <Note>{t('qa', 'summaryNoReports')}</Note>;

  const downloadPlot = () => {
    const svg = plotRef.current?.querySelector('svg');
    if (!svg) return;
    triggerDownload(
      svgBlob(serializeSvg(svg, summary.truncated ? t('qa', 'summaryTruncated') : undefined)),
      `quality-summary-${projectId}.svg`,
    );
  };

  return (
    <div className="flex flex-col gap-4 p-2">
      {summary.truncated && (
        <p role="note" className="rounded-md border border-border/50 px-3 py-1.5 text-[13px]">{t('qa', 'summaryTruncated')}</p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <caption className="sr-only">{t('qa', 'summaryTableLabel')}</caption>
          <thead>
            <tr className="border-b border-border/50 text-left text-muted-foreground">
              <th scope="col" className="px-2 py-1 font-medium">{t('qa', 'summaryReport')}</th>
              {summary.domains.map((domain) => (
                <th key={domain} scope="col" className="px-2 py-1 font-medium">{domain}</th>
              ))}
              {summary.overall_labels.map((overall) => (
                <th key={`overall-${overall}`} scope="col" className="px-2 py-1 font-medium">{overall}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {summary.rows.map((row) => (
              <tr key={row.article_id} className="border-b border-border/30">
                <th scope="row" className="px-2 py-1 text-left font-medium">{row.label}</th>
                {[...row.cells, ...row.overalls].map((cell, i) => (
                  <JudgmentCell key={`${row.article_id}-${i}`} label={cell.label} tone={cell.tone} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {summary.traffic_light && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <ul className="flex flex-wrap gap-x-3 text-[12px] text-muted-foreground">
              {TONES.map((tone) => (
                <li key={tone} className="inline-flex items-center gap-1">
                  <span aria-hidden="true" className="inline-block size-2 rounded-full" style={{backgroundColor: TONE_FILL[tone]}} />
                  {toneName(tone)}
                </li>
              ))}
            </ul>
            <Button variant="ghost" size="sm" onClick={downloadPlot}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('qa', 'summaryDownloadSvg')}
            </Button>
          </div>
          <div ref={plotRef} className="overflow-x-auto rounded-md border border-border/50 bg-white p-2">
            <TrafficLightPlot summary={summary} />
          </div>
        </div>
      )}
    </div>
  );
}

interface TabProps {
  projectId: string;
  selection: ScopeSelection;
  templates: ProjectTemplate[];
  activeTemplate: ProjectTemplate | null;
  onSelectTemplate: (templateId: string) => void;
  isManager: boolean;
}

/** The scope bar and the template selector, around the summary of the chosen scope and template. */
export function QualitySummaryTab({projectId, selection, templates, activeTemplate, onSelectTemplate, isManager}: TabProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="px-2">
        <HITLActiveTemplateBar templates={templates} activeTemplate={activeTemplate} onSelect={onSelectTemplate} />
      </div>
      <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate?.id}>
        {(scope) => (
          <QualitySummaryBody projectId={projectId} scope={scope} templateId={activeTemplate?.id ?? null} isManager={isManager} />
        )}
      </ScopedView>
    </div>
  );
}
