import {Link} from 'react-router';

import {Badge} from '@/components/ui/badge';
import {roleLabel} from '@/lib/analysis/roleLabel';
import {t} from '@/lib/copy';
import type {AnalysisRow} from '@/services/extractionAnalysisService';

type Gap = AnalysisRow['gaps'][number];
type Flag = AnalysisRow['flags'][number];
type Evidence = AnalysisRow['values'][number]['evidence'];

/** The columns that carry a published value, in reading order. Each is also an analysis role. */
const VALUE_COLUMNS = ['estimate', 'lower', 'upper', 'se', 'n', 'events'] as const;
/** The columns that identify the unit; plain labels from the same role vocabulary. */
const IDENTITY_COLUMNS = ['outcome', 'timepoint', 'model', 'cohort'] as const;

const GAP_COPY = {
  not_extracted: 'gapNotExtracted',
  ambiguous_siblings: 'gapAmbiguousSiblings',
  absent: 'gapAbsent',
  rejected: 'gapRejected',
  cleared: 'gapCleared',
  nonconforming: 'gapNonconforming',
} as const satisfies Record<Gap['reason'], string>;

const FLAG_COPY = {
  missing_uncertainty: 'flagMissingUncertainty',
  unit_mismatch: 'flagUnitMismatch',
  repeated_cohort: 'flagRepeatedCohort',
  shared_study: 'flagSharedStudy',
  open_overlap: 'flagOpenOverlap',
  version_differs: 'flagVersionDiffers',
} as const satisfies Record<Flag, string>;

/**
 * A stored value as text, exactly as the server sent it. There is deliberately
 * no number formatting, rounding or locale handling here: prumo shows published
 * values and calculates nothing. The server sends a value stored as text as a
 * JSON string, which prints untouched; a JSON number is already a JS number by
 * the time it gets here, so `String` is all the client can do (`1e-7`, `1e+21`,
 * `-0` -> `0` follow JS, pinned in AnalysisTable.test.tsx). An integer beyond 2^53
 * never arrives as a number: the server sends its digits as text.
 */
function verbatim(value: AnalysisRow['estimate']): string {
  return value === null ? '' : String(value);
}

function evidenceTitle(evidence: Evidence): string {
  return [
    evidence.page === null ? null : t('analysis', 'evidencePage').replace('{{page}}', String(evidence.page)),
    evidence.quote,
    evidence.stale ? t('analysis', 'evidenceStale') : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' - ');
}

/** A gap as a text badge. An unknown reason (a newer server) shows as sent, never as an empty badge. */
function GapBadge({gap}: {gap: Gap}) {
  const key = (GAP_COPY as Record<string, (typeof GAP_COPY)[Gap['reason']]>)[gap.reason];
  return (
    <Badge variant="outline" className="font-normal text-muted-foreground">
      {key ? t('analysis', key) : gap.reason}
    </Badge>
  );
}

function ValueCell({projectId, row, role}: {projectId: string; row: AnalysisRow; role: string}) {
  const gap = row.gaps.find((g) => g.role === role);
  const value = row.values.find((v) => v.role === role);
  const text = verbatim(row[role as (typeof VALUE_COLUMNS)[number]]);
  return (
    <td className="px-2 py-1 align-top tabular-nums">
      {text !== '' && <span>{text}</span>}
      {gap && <GapBadge gap={gap} />}
      {value && (
        <Link
          className="ml-1.5 text-[11px] text-muted-foreground underline"
          to={`/projects/${projectId}/extraction/${value.evidence.article_id}`}
          title={evidenceTitle(value.evidence)}
        >
          {t('analysis', 'evidenceOpen')}{' '}
          <span className="sr-only">{`${roleLabel(role)} ${row.article_label}`}</span>
        </Link>
      )}
    </td>
  );
}

/** One row per analysis unit, in the order the server returned them. */
export function AnalysisTable({projectId, rows}: {projectId: string; rows: AnalysisRow[]}) {
  return (
    <div className="overflow-x-auto rounded-md border border-border/50">
      <table aria-label={t('analysis', 'tableLabel')} className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-border/50 text-left text-[11px] uppercase tracking-[0.05em] text-muted-foreground">
            <th scope="col" className="px-2 py-1.5 font-medium">{t('analysis', 'colArticle')}</th>
            {IDENTITY_COLUMNS.map((role) => (
              <th key={role} scope="col" className="px-2 py-1.5 font-medium">{roleLabel(role)}</th>
            ))}
            <th scope="col" className="px-2 py-1.5 font-medium">{t('analysis', 'colMeasure')}</th>
            {VALUE_COLUMNS.map((role) => (
              <th key={role} scope="col" className="px-2 py-1.5 font-medium">{roleLabel(role)}</th>
            ))}
            <th scope="col" className="px-2 py-1.5 font-medium">{t('analysis', 'colUnit')}</th>
            <th scope="col" className="px-2 py-1.5 font-medium">{t('analysis', 'colFlags')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.article_id}:${row.unit_key}`} className="border-b border-border/40 last:border-b-0 hover:bg-muted/40">
              <th scope="row" className="px-2 py-1 text-left align-top font-normal">
                <Link className="underline" to={`/projects/${projectId}/extraction/${row.article_id}`}>
                  {row.article_label}
                </Link>
              </th>
              {IDENTITY_COLUMNS.map((role) => {
                const gap = row.gaps.find((g) => g.role === role);
                return (
                  <td key={role} className="px-2 py-1 align-top">
                    {row[role] ?? ''}
                    {gap && <GapBadge gap={gap} />}
                  </td>
                );
              })}
              <td className="px-2 py-1 align-top">{row.measure ?? ''}</td>
              {VALUE_COLUMNS.map((role) => (
                <ValueCell key={role} projectId={projectId} row={row} role={role} />
              ))}
              <td className="px-2 py-1 align-top">{row.unit ?? ''}</td>
              <td className="px-2 py-1 align-top">
                <div className="flex flex-wrap gap-1">
                  {row.flags.map((flag) => {
                    const key = (FLAG_COPY as Record<string, (typeof FLAG_COPY)[Flag]>)[flag];
                    return (
                      <Badge key={flag} variant="outline" className="font-normal">
                        {key ? t('analysis', key) : flag}
                      </Badge>
                    );
                  })}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
