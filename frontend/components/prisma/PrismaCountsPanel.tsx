/**
 * The PRISMA tab: identification, title/abstract and (when on) full-text numbers, read
 * as the server counts them. Blind review: the payload carries outcomes only,
 * so nothing here can tell a record awaiting a peer from one in conflict, and
 * nothing is derived client-side to try. The flow diagram is a later version.
 */
import {useId} from 'react';

import {AiUseStatement} from '@/components/prisma/AiUseStatement';
import {StudiesReconciliation} from '@/components/prisma/StudiesReconciliation';
import {ErrorState} from '@/components/patterns/ErrorState';
import {LoadingState, Notice} from '@/components/screening/ScreeningParts';
import {usePrismaCounts} from '@/hooks/screening/usePrismaCounts';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {excludedBy, exclusionReasons} from '@/lib/reporting/flow';
import {cn} from '@/lib/utils';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import type {PrismaCountsRead} from '@/services/screeningService';

interface Line {
  /** Unique within its section: a reason or a raw source may repeat a label. */
  id: string;
  label: string;
  count: number | string;
  /** A breakdown of the line above it; `deeper` of a nested one. */
  nested?: boolean | 'deeper';
}

function CountsSection({title, lines}: {title: string; lines: Line[]}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {title}
      </h3>
      <table className="w-full text-[13px]">
        <tbody>
          {lines.map((line) => (
            <tr key={line.id} className="h-9 border-b border-border/30 last:border-b-0">
              <th
                scope="row"
                className={cn(
                  'wrap-anywhere py-1.5 text-left font-normal',
                  line.nested ? 'text-muted-foreground' : 'text-foreground',
                  line.nested && (line.nested === 'deeper' ? 'pl-8' : 'pl-4'),
                )}
              >
                {line.label}
              </th>
              <td className="whitespace-nowrap py-1.5 pl-3 text-right font-medium tabular-nums text-foreground">{line.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * Reports chosen outside prumo, by source and date. What was screened before
 * they were selected is never counted here: it is "Not recorded", a literal,
 * never a number from the server and never zero.
 */
function externalLines(counts: PrismaCountsRead): Line[] {
  return [
    ...(counts.selected_outside_groups ?? []).map(({source, selected_on, count}) => ({
      id: `external:${source}:${selected_on ?? ''}`,
      label: t('screening', 'prismaExternalLine')
        .replace('{{source}}', source)
        .replace(
          '{{date}}',
          selected_on ? formatCalendarDate(selected_on) : t('screening', 'prismaExternalDateUnknown'),
        ),
      count,
    })),
    {id: 'external-screened-before', label: t('screening', 'prismaScreenedBefore'), count: t('screening', 'prismaNotRecorded')},
  ];
}

/** Before screening began, nobody removed these records: they were not screened here. An older server sends no flag. */
function otherRemovedLabel(counts: PrismaCountsRead): string {
  return t('screening', counts.screening_began === false ? 'prismaNotScreenedInPrumo' : 'prismaOtherRemoved');
}

function identificationLines(counts: PrismaCountsRead): Line[] {
  return [
    ...counts.identified.map(({source, label, count}) => ({
      id: `source:${source}:${label ?? ''}`,
      label: prismaSourceLabel(source, label),
      count,
      nested: true,
    })),
    {id: 'total', label: t('screening', 'prismaIdentifiedTotal'), count: counts.identified_total},
    {id: 'duplicates', label: t('screening', 'prismaDuplicates'), count: counts.duplicates_removed},
    {id: 'not-retrieved', label: t('screening', 'prismaRecordsNotFound'), count: counts.records_not_found},
    {id: 'other-removed', label: otherRemovedLabel(counts), count: counts.other_removed},
  ];
}

function screeningLines(counts: PrismaCountsRead): Line[] {
  const by = excludedBy(counts);
  // The reasons are people's.
  const nested: Line['nested'] = by.length > 0 ? 'deeper' : true;
  return [
    {id: 'screened', label: t('screening', 'prismaScreened'), count: counts.screened},
    // As in the diagram: the lines below add up to these.
    ...(counts.screened_decided === counts.screened
      ? []
      : [{id: 'with-outcome', label: t('screening', 'prismaDecided'), count: counts.screened_decided, nested: true}]),
    // An older server sends no such count.
    ...(counts.not_yet_screened === undefined
      ? []
      : [{id: 'not-yet-screened', label: t('screening', 'prismaNotYetScreened'), count: counts.not_yet_screened}]),
    {id: 'excluded', label: t('screening', 'prismaExcluded'), count: counts.excluded},
    ...by.map(({key, count}) => ({id: key, label: t('reporting', key), count, nested: true})),
    ...exclusionReasons(counts).map(({id, reason, count}) => ({id, label: reason, count, nested})),
    {id: 'ta-included', label: t('screening', 'prismaTaIncluded'), count: counts.ta_included},
    ...(counts.kept_by_automation
      ? [{id: 'kept-by-ai', label: t('reporting', 'keptByAutomation'), count: counts.kept_by_automation, nested: true}]
      : []),
    ...(counts.ta_maybe > 0
      ? [{id: 'ta-maybe', label: t('screening', 'prismaTaMaybe'), count: counts.ta_maybe}]
      : []),
  ];
}

function reportsLines(counts: PrismaCountsRead): Line[] {
  const inProgress = counts.full_text_in_progress === true;
  const pending = t('screening', 'prismaInProgress');
  const num = (n: number | null): number | string => (inProgress ? pending : (n ?? 0));
  const byReason = counts.reports_excluded_by_reason ?? [];
  const excludedTotal = byReason.reduce((sum, {count}) => sum + count, 0);
  return [
    {id: 'sought', label: t('screening', 'prismaReportsSought'), count: num(counts.sought_for_retrieval)},
    {id: 'not-retrieved-reports', label: t('screening', 'prismaReportsNotRetrieved'), count: num(counts.reports_not_retrieved)},
    {id: 'assessed', label: t('screening', 'prismaReportsAssessed'), count: num(counts.reports_assessed)},
    {id: 'reports-excluded', label: t('screening', 'prismaReportsExcluded'), count: num(excludedTotal)},
    ...(inProgress
      ? []
      : byReason
          .filter(({count}) => count > 0)
          .map(({reason, count}) => ({id: `report-reason:${reason}`, label: reason, count, nested: true}))),
    {id: 'reports-included', label: t('screening', counts.selected_outside ? 'prismaReportsIncludedByScreening' : 'prismaReportsIncluded'), count: num(counts.reports_included)},
  ];
}

export function PrismaCountsPanel({projectId}: {projectId: string}) {
  const query = usePrismaCounts(projectId);

  if (query.isPending) return <LoadingState />;
  if (query.isError) {
    return (
      <ErrorState
        title={t('screening', 'loadErrorTitle')}
        message={screeningErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const counts = query.data;
  if (counts.screened === 0 && !counts.not_yet_screened) {
    return (
      <Notice title={t('screening', 'prismaEmptyTitle')} body={t('screening', 'prismaEmptyBody')}>
        {counts.other_removed > 0 && (
          <p className="text-[13px] text-muted-foreground">
            <span>{otherRemovedLabel(counts)}</span>{' '}
            <span className="font-medium tabular-nums text-foreground">{counts.other_removed}</span>
          </p>
        )}
        {Boolean(counts.selected_outside) && (
          <CountsSection title={t('screening', 'prismaExternalTitle')} lines={externalLines(counts)} />
        )}
        <StudiesReconciliation projectId={projectId} counts={counts} />
      </Notice>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-6">
      <h2 className="text-sm font-semibold text-foreground">{t('screening', 'prismaTitle')}</h2>
      <CountsSection title={t('screening', 'prismaIdentification')} lines={identificationLines(counts)} />
      {Boolean(counts.selected_outside) && (
        <CountsSection title={t('screening', 'prismaExternalTitle')} lines={externalLines(counts)} />
      )}
      <CountsSection title={t('screening', 'prismaScreening')} lines={screeningLines(counts)} />
      {counts.reports_assessed !== null && (
        <CountsSection title={t('screening', 'prismaFullText')} lines={reportsLines(counts)} />
      )}
      <StudiesReconciliation projectId={projectId} counts={counts} />
      <AiUseStatement projectId={projectId} />
    </div>
  );
}
