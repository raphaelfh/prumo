/**
 * Extraction > Analysis: the published values of finalized reports, mapped to
 * analysis roles, one row per analysis unit. Rows are shown exactly as the
 * server returned them; prumo calculates, rounds and reorders nothing here.
 */
import {useId, useState} from 'react';
import {Link} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Skeleton} from '@/components/ui/skeleton';
import {useExtractionAnalysis} from '@/hooks/extraction/useExtractionAnalysis';
import {roleLabel} from '@/lib/analysis/roleLabel';
import {t} from '@/lib/copy';
import type {ListScope} from '@/lib/scope';
import type {AnalysisOmitted, AnalysisPreview} from '@/services/extractionAnalysisService';

import {AnalysisFacets, type FacetKey, type FacetSelection} from './AnalysisFacets';
import {AnalysisSetupState} from './AnalysisSetupState';
import {AnalysisTable} from './AnalysisTable';

const NO_FACETS: FacetSelection = {outcomes: '', timepoints: '', models: '', cohorts: ''};
const ROW_FIELD: Record<FacetKey, 'outcome' | 'timepoint' | 'model' | 'cohort'> = {
  outcomes: 'outcome',
  timepoints: 'timepoint',
  models: 'model',
  cohorts: 'cohort',
};

const OMIT_COPY = {
  no_estimate: 'omitNoEstimate',
  estimate_not_answered: 'omitEstimateNotAnswered',
  identity_not_joinable: 'omitNotJoinable',
  not_finalized: 'omitNotFinalized',
} as const satisfies Record<AnalysisOmitted['reason'], string>;

function count(n: number, one: 'rowCountOne' | 'omittedCountOne' | 'evaluatedOne', many: 'rowCount' | 'omittedCount' | 'evaluated') {
  return n === 1 ? t('analysis', one) : t('analysis', many).replace('{{n}}', String(n));
}

function MissingSummary({missing, filtered}: {missing: AnalysisPreview['missing']; filtered: boolean}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="rounded-md border border-border/50 px-3 py-2 text-[13px]">
      <h3 id={headingId} className="text-[12px] font-medium text-foreground">{t('analysis', 'missingTitle')}</h3>
      {filtered && <p className="text-[12px] text-muted-foreground">{t('analysis', 'missingAllRows')}</p>}
      {missing.rows_with_gaps === 0 ? (
        <p className="text-muted-foreground">{t('analysis', 'missingNone')}</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {t('analysis', 'missingRows')
              .replace('{{m}}', String(missing.rows_with_gaps))
              .replace('{{n}}', String(missing.rows))}
          </p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground">
            {missing.by_role.map(({role, rows}) => (
              <li key={role}>
                {t('analysis', rows === 1 ? 'missingRoleOne' : 'missingRole')
                  .replace('{{role}}', roleLabel(role))
                  .replace('{{n}}', String(rows))}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function OmittedList({projectId, omitted}: {projectId: string; omitted: AnalysisOmitted[]}) {
  if (omitted.length === 0) return null;
  return (
    <details className="rounded-md border border-border/50 px-3 py-2 text-[13px]">
      <summary className="select-none">{count(omitted.length, 'omittedCountOne', 'omittedCount')}</summary>
      <ul className="mt-2 flex flex-col gap-1">
        {omitted.map((item, index) => (
          <li key={`${item.article_id}:${item.unit_key ?? ''}:${index}`} className="flex flex-wrap items-baseline gap-x-2">
            <Link className="underline" to={`/projects/${projectId}/extraction/${item.article_id}`}>
              {item.article_label}
            </Link>
            <span className="text-muted-foreground">
              {(OMIT_COPY as Record<string, (typeof OMIT_COPY)[AnalysisOmitted['reason']]>)[item.reason]
                ? t('analysis', OMIT_COPY[item.reason])
                : item.reason}
            </span>
            {item.detail && <span className="text-[12px] text-muted-foreground">{item.detail}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

interface AnalysisViewProps {
  projectId: string;
  templateId: string;
  scope: ListScope;
  isManager: boolean;
}

export function AnalysisView({projectId, templateId, scope, isManager}: AnalysisViewProps) {
  const query = useExtractionAnalysis(projectId, templateId, scope);
  const [chosen, setChosen] = useState<FacetSelection>(NO_FACETS);

  if (query.isError) {
    const status = (query.error as {status?: number}).status;
    return (
      <ErrorState
        title={t('analysis', 'errorTitle')}
        message={
          status === 403
            ? t('analysis', 'forbiddenBody')
            : status === 404
              ? t('analysis', 'notFoundBody')
              : t('analysis', 'errorBody')
        }
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!query.isSuccess) {
    return (
      <div role="status" aria-busy="true" aria-label={t('analysis', 'loading')} className="space-y-2 p-2">
        <Skeleton className="h-6 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const data = query.data;
  if (!data.mapped) return <AnalysisSetupState projectId={projectId} isManager={isManager} />;

  // A choice the latest read no longer offers counts as "All" rather than hiding every row.
  const selection: FacetSelection = {
    outcomes: data.facets.outcomes.includes(chosen.outcomes) ? chosen.outcomes : '',
    timepoints: data.facets.timepoints.includes(chosen.timepoints) ? chosen.timepoints : '',
    models: data.facets.models.includes(chosen.models) ? chosen.models : '',
    cohorts: data.facets.cohorts.includes(chosen.cohorts) ? chosen.cohorts : '',
  };
  const visible = data.rows.filter((row) =>
    (Object.keys(selection) as FacetKey[]).every((key) => selection[key] === '' || row[ROW_FIELD[key]] === selection[key]),
  );
  const versionDiffers = data.rows.some((row) => row.flags.includes('version_differs'));

  return (
    <section aria-label={t('analysis', 'title')} className="mx-auto flex w-full max-w-[1400px] flex-col gap-3 px-3 py-3">
      <div>
        <h2 className="text-sm font-medium text-foreground">{t('analysis', 'title')}</h2>
        <p className="text-[13px] text-muted-foreground">{t('analysis', 'intro')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] tabular-nums text-muted-foreground">
        <span>{count(visible.length, 'rowCountOne', 'rowCount')}</span>
        <span>{count(data.evaluated_articles, 'evaluatedOne', 'evaluated')}</span>
      </div>
      {data.truncated && (
        <p role="note" className="rounded-md border border-border/50 px-3 py-1.5 text-[13px]">{t('analysis', 'truncated')}</p>
      )}
      {versionDiffers && (
        <p role="note" className="rounded-md border border-border/50 px-3 py-1.5 text-[13px]">{t('analysis', 'versionDiffersNote')}</p>
      )}
      <MissingSummary missing={data.missing} filtered={Object.values(selection).some((v) => v !== '')} />
      <AnalysisFacets
        facets={data.facets}
        selection={selection}
        onChange={(key, value) => setChosen({...selection, [key]: value})}
      />
      {data.rows.length === 0 ? (
        <div className="flex flex-col items-center gap-1 px-4 py-12 text-center">
          <h3 className="text-[15px] font-medium">{t('analysis', 'emptyTitle')}</h3>
          <p className="max-w-sm text-[13px] text-muted-foreground">{t('analysis', 'emptyBody')}</p>
        </div>
      ) : (
        <AnalysisTable projectId={projectId} rows={visible} />
      )}
      <OmittedList projectId={projectId} omitted={data.omitted} />
    </section>
  );
}
