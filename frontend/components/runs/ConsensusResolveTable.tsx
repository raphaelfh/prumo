/**
 * The consensus stage's table (`RunReviewerComparison` in resolve mode): every
 * reviewer's answer beside the final one, filter chips, per-row adopt ("Use
 * this value") and a typed override. Presentational: every mutation is a
 * caller callback.
 */
import { useEffect, useRef, useState, type Ref } from 'react';
import { ShieldCheck } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { DispositionRowField } from '@/components/extraction/DispositionRow';
import type { FieldValueEditorField } from '@/components/extraction/FieldValueEditor';
import { Answer, FieldLabelCell, ReviewerAnswer, ReviewerColumnHeader } from '@/components/runs/ComparisonCells';
import { ConsensusOverrideEditor } from '@/components/runs/ConsensusOverrideEditor';
import { ReviewerAITrace } from '@/components/runs/ReviewerAITrace';
import { STACKED } from '@/components/runs/stackedTable';
import type {
  ComparisonEntityType,
  ComparisonField,
  ComparisonInstance,
  ComparisonResolution,
  ConsensusTraceContext,
} from '@/components/runs/RunReviewerComparison';
import type { ReviewerDecisionResponse } from '@/hooks/runs/types';
import { t } from '@/lib/copy';
import { absentReasonLabel } from '@/lib/extraction/absentReasonLabel';
import { toFormValue } from '@/lib/extraction/valueSemantics';
import { buildPeerAdoptionMap } from '@/lib/runs/adoption';
import { answerText } from '@/lib/runs/answerText';
import { coordKey } from '@/lib/runs/coord';
import { entryLabel } from '@/lib/runs/entryLabel';
import type { CoordStatus, ResolvedConsensusLike } from '@/lib/runs/reconciliation';
import { reviewerName } from '@/lib/runs/reviewerName';
import { cn } from '@/lib/utils';

function toEditorField(
  field: ComparisonField,
): FieldValueEditorField & DispositionRowField {
  return {
    id: field.id,
    label: field.label ?? field.name ?? field.id,
    field_type: field.field_type ?? 'text',
    allowed_values: field.allowed_values,
    unit: field.unit,
    allowed_units: field.allowed_units,
    allow_other: field.allow_other,
    other_label: field.other_label,
    other_placeholder: field.other_placeholder,
    allows_no_information: field.allows_no_information,
    allows_not_applicable: field.allows_not_applicable,
    allows_not_evaluated: field.allows_not_evaluated,
  };
}

const STATUS_CLASS: Record<Exclude<CoordStatus, 'resolved'>, string> = {
  conflict: 'border-warning/30 bg-warning/10 text-warning',
  required_gap: 'border-warning/30 bg-warning/10 text-warning',
  single_filler: 'border-border/60 text-muted-foreground',
  agreed: 'border-success/30 bg-success/10 text-success',
};

function statusBadgeLabel(status: Exclude<CoordStatus, 'resolved'>): string {
  switch (status) {
    case 'conflict':
      return t('consensus', 'statusConflict');
    case 'required_gap':
      return t('consensus', 'badgeRequiredGap');
    case 'single_filler':
      return t('consensus', 'badgeSingleFiller');
    case 'agreed':
      return t('consensus', 'statusAgreed');
  }
}

type ResolveFilter = 'dropped' | 'attention' | 'single' | 'all' | 'resolved';

interface FlatRow {
  coordKey: string;
  entityLabel: string;
  fieldLabel: string;
  instanceId: string;
  field: ComparisonField;
}

export function ConsensusResolveTable({
  decisionsByCoord,
  entityTypes,
  instancesByEntityType,
  reviewerIds,
  reviewerLabelById,
  reviewerAvatarById,
  resolution,
  aiTrace,
}: {
  decisionsByCoord: Map<string, ReviewerDecisionResponse[]>;
  entityTypes: ComparisonEntityType[];
  instancesByEntityType: Map<string, ComparisonInstance[]>;
  reviewerIds: string[];
  reviewerLabelById: Record<string, string>;
  reviewerAvatarById: Record<string, string | null | undefined>;
  resolution: ComparisonResolution;
  aiTrace?: ConsensusTraceContext;
}) {
  const [chosen, setFilter] = useState<ResolveFilter>('attention');
  const dropped = resolution.dropped;
  const droppedKeys = new Set(dropped?.coords.map((c) => coordKey(c.instanceId, c.fieldId)));
  // Asked to see them from the publish question: show them, and go to the first.
  const asked = dropped?.shown ?? 0;
  const [answered, setAnswered] = useState(asked);
  if (asked !== answered) {
    setAnswered(asked);
    setFilter('dropped');
  }
  const firstDropped = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (asked > 0) firstDropped.current?.focus();
  }, [asked]);
  // The last one was put back: nothing is left under that filter.
  const filter = chosen === 'dropped' && droppedKeys.size === 0 ? 'attention' : chosen;
  const rows: FlatRow[] = [];
  for (const et of entityTypes) {
    for (const inst of instancesByEntityType.get(et.id) ?? []) {
      for (const field of et.fields) {
        const entityLabel = entryLabel(et, inst);
        rows.push({
          coordKey: coordKey(inst.id, field.id),
          entityLabel,
          fieldLabel: field.label ?? field.name ?? field.id,
          instanceId: inst.id,
          field,
        });
      }
    }
  }

  const { view } = resolution;
  const visible = rows.filter((r) => {
    if (filter === 'dropped') return droppedKeys.has(r.coordKey);
    const s = view.statusByCoord.get(r.coordKey);
    // What stands between the run and publishing. An answer by one person can
    // be published as it is, so it waits in its own tab.
    if (filter === 'attention') return s === 'conflict' || s === 'required_gap';
    if (filter === 'single') return s === 'single_filler';
    if (filter === 'resolved') return s === 'resolved';
    return true;
  });

  const columnCount = reviewerIds.length + 2; // field + reviewers + consensus
  const chips: Array<{ id: ResolveFilter; label: string; count: number | null }> = [
    ...(droppedKeys.size > 0
      ? [{ id: 'dropped' as const, label: t('consensus', 'filterDropped'), count: droppedKeys.size }]
      : []),
    { id: 'attention', label: t('consensus', 'filterAttention'), count: view.needsAttentionCount },
    { id: 'single', label: t('consensus', 'filterSingle'), count: view.singleFillerCount },
    { id: 'all', label: t('consensus', 'filterAll'), count: null },
    { id: 'resolved', label: t('consensus', 'filterResolved'), count: view.resolvedCount },
  ];

  return (
      <div className="space-y-3" data-testid="run-reviewer-comparison">
        <div className="flex flex-wrap items-center gap-1.5" data-testid="consensus-filters">
          {chips.map((c) => (
            <Button
              key={c.id}
              type="button"
              size="sm"
              variant={filter === c.id ? 'secondary' : 'ghost'}
              aria-pressed={filter === c.id}
              onClick={() => setFilter(c.id)}
              data-testid={`consensus-filter-${c.id}`}
            >
              {c.label}
              {c.count !== null ? (
                <span className="ml-1 text-muted-foreground">· {c.count}</span>
              ) : null}
            </Button>
          ))}
        </div>

        {visible.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground" data-testid="consensus-nothing">
            {/* No reviewer recorded anything and nothing is resolved: approve-finalize has
                nothing to publish, so name the arbitrator's real exit instead. */}
            {reviewerIds.length === 0 && view.resolvedCount === 0
              ? t('runs', 'approveNothingRecorded')
              : t('consensus', 'nothingToReconcile')}
          </p>
        ) : (
          <div className={cn('overflow-x-auto', STACKED.pane)}>
            <table className={STACKED.table}>
              <thead className={STACKED.head}>
                <tr className="border-b border-border/60 text-left">
                  <th className="py-2 pr-4 font-medium text-muted-foreground">
                    {t('shared', 'fieldLabel')}
                  </th>
                  {reviewerIds.map((rid) => (
                    <ReviewerColumnHeader key={rid} name={reviewerName(reviewerLabelById, rid)} avatar={reviewerAvatarById[rid]} />
                  ))}
                  <th className="px-3 py-2 font-medium min-w-[13rem]">
                    {t('consensus', 'consensusColumnLabel')}
                  </th>
                </tr>
              </thead>
              <tbody className={STACKED.body}>
                {visible.map((r, index) => (
                  <ResolveRow
                    key={r.coordKey}
                    row={r}
                    rowRef={filter === 'dropped' && index === 0 ? firstDropped : undefined}
                    publishedBefore={droppedKeys.has(r.coordKey) ? dropped?.before[r.coordKey] : undefined}
                    leftEmptyBy={resolution.peersRevealed && droppedKeys.has(r.coordKey) ? dropped?.leftEmptyBy.get(r.coordKey) ?? [] : []}
                    peers={decisionsByCoord.get(r.coordKey) ?? []}
                    reviewerIds={reviewerIds}
                    reviewerLabelById={reviewerLabelById}
                    status={view.statusByCoord.get(r.coordKey)}
                    resolved={view.resolvedByCoord.get(r.coordKey)}
                    peersRevealed={resolution.peersRevealed}
                    disabled={resolution.disabled}
                    columnCount={columnCount}
                    onSelectExisting={resolution.onSelectExisting}
                    onManualOverride={resolution.onManualOverride}
                    aiTrace={aiTrace}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
  );
}

function ResolveRow({
  row,
  rowRef,
  publishedBefore,
  leftEmptyBy,
  peers,
  reviewerIds,
  reviewerLabelById,
  status,
  resolved,
  peersRevealed,
  disabled,
  columnCount,
  onSelectExisting,
  onManualOverride,
  aiTrace,
}: {
  row: FlatRow;
  rowRef: Ref<HTMLTableRowElement> | undefined;
  /** Published before the reopen, and with no answer now. */
  publishedBefore: unknown;
  /** The reviewers who cleared it, where it was published before. */
  leftEmptyBy: readonly string[];
  peers: ReviewerDecisionResponse[];
  reviewerIds: string[];
  reviewerLabelById: Record<string, string>;
  // Undefined ⇒ an untouched, non-required coord (in no bucket): shown only
  // under the "All" filter, non-actionable, no status badge.
  status: CoordStatus | undefined;
  resolved: ResolvedConsensusLike | undefined;
  peersRevealed: boolean;
  disabled: boolean;
  columnCount: number;
  onSelectExisting: ComparisonResolution['onSelectExisting'];
  onManualOverride: ComparisonResolution['onManualOverride'];
  aiTrace?: ConsensusTraceContext;
}) {
  const [editing, setEditing] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const isResolved = !!resolved;
  // Agreed rows (and untouched optional coords) are non-actionable — arbitrator
  // override on agreed rows is out of scope; every other state can be
  // adopted / overridden.
  const canAct = status !== 'agreed' && status !== undefined;
  const showActions = canAct && (!isResolved || editing);

  const close = () => {
    setEditing(false);
    setOverrideOpen(false);
  };

  const resolvedReviewerName =
    resolved?.mode === 'select_existing'
      ? (() => {
          const d = peers.find((x) => x.id === resolved.selected_decision_id);
          return d ? reviewerName(reviewerLabelById, d.reviewer_id) : null;
        })()
      : null;

  // Seed for "Change" on a manual override: the stored envelope read back to
  // the form shape. A coded marker seeds empty (the editor's marker toggle can
  // re-select it) so a re-save can't materialize the label as an in-band string.
  const overrideSeed =
    resolved?.mode === 'manual_override' && absentReasonLabel(resolved.value) === null
      ? toFormValue(resolved.value)
      : undefined;

  return (
    <>
      <tr
        ref={rowRef}
        tabIndex={rowRef ? -1 : undefined}
        className={cn(STACKED.row, 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring')}
        data-testid={`consensus-coord-${row.coordKey}`}
      >
        <FieldLabelCell
          entityLabel={row.entityLabel}
          fieldLabel={row.fieldLabel}
          instanceId={row.instanceId}
          field={row.field}
          peers={peers}
          reviewerLabelById={reviewerLabelById}
          aiTrace={aiTrace}
        />
        {reviewerIds.map((rid) => {
          const decision = peers.find((d) => d.reviewer_id === rid);
          return (
            <td key={rid} data-label={reviewerName(reviewerLabelById, rid)} className={STACKED.cell}>
              {decision && decision.decision !== 'reject' ? (
                <span className="flex flex-col items-start gap-1">
                  <span className="flex items-center gap-1">
                    <span><Answer value={decision.value} field={row.field} /></span>
                    {aiTrace ? (
                      <ReviewerAITrace
                        decision={decision}
                        field={row.field}
                        articleId={aiTrace.articleId}
                        getHistory={aiTrace.getHistory}
                        reviewerLabel={reviewerName(reviewerLabelById, rid)}
                        adoptionByProposalId={buildPeerAdoptionMap(peers, reviewerLabelById, {
                          excludeReviewerId: rid,
                        })}
                        hasAISuggestion={
                          aiTrace.aiSuggestions
                            ? !!aiTrace.aiSuggestions[coordKey(row.instanceId, row.field.id)]
                            : null
                        }
                      />
                    ) : null}
                  </span>
                  {showActions ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      aria-label={t('consensus', 'adoptValueAria')
                        .replace('{{value}}', answerText(decision.value, row.field) ?? t('shared', 'compareNoValue'))
                        .replace('{{reviewer}}', reviewerName(reviewerLabelById, rid))}
                      onClick={() =>
                        void onSelectExisting({
                          instanceId: row.instanceId,
                          fieldId: row.field.id,
                          decisionId: decision.id,
                        })
                      }
                      data-testid={`consensus-accept-${decision.id}`}
                    >
                      {t('consensus', 'panelUseThisValue')}
                    </Button>
                  ) : null}
                </span>
              ) : (
                <span className="text-muted-foreground"><ReviewerAnswer decision={decision} field={row.field} /></span>
              )}
            </td>
          );
        })}
        <td data-label={t('consensus', 'consensusColumnLabel')} className={STACKED.cell}>
          {isResolved && !editing ? (
            <div className="space-y-1" data-testid={`consensus-resolved-${row.coordKey}`}>
              <Badge
                variant="outline"
                className="border-success/30 bg-success/10 text-success"
              >
                <ShieldCheck className="mr-1 h-3 w-3" />
                {t('consensus', 'panelResolved')}
              </Badge>
              <div className="text-sm"><Answer value={resolved!.value} field={row.field} /></div>
              <div className="text-[11px] text-muted-foreground">
                {resolved!.mode === 'manual_override'
                  ? t('consensus', 'resolvedCustom')
                  : peersRevealed && resolvedReviewerName
                    ? t('consensus', 'resolvedFromReviewer').replace(
                        '{{reviewer}}',
                        resolvedReviewerName,
                      )
                    : t('consensus', 'resolvedCustom')}
              </div>
              {resolved!.rationale ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-help text-[11px] underline decoration-dotted">
                      {t('consensus', 'resolvedRationaleLabel')}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="max-w-xs">{resolved!.rationale}</p>
                  </TooltipContent>
                </Tooltip>
              ) : null}
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    setEditing(true);
                    if (resolved!.mode === 'manual_override') setOverrideOpen(true);
                  }}
                  data-testid={`consensus-change-${row.coordKey}`}
                >
                  {t('consensus', 'change')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-1.5">
              {status && status !== 'resolved' ? (
                <Badge variant="outline" className={STATUS_CLASS[status]}>
                  {statusBadgeLabel(status)}
                </Badge>
              ) : status === undefined ? (
                <span className="text-muted-foreground">—</span>
              ) : null}
              {publishedBefore !== undefined ? (
                <>
                  <span className="text-xs text-muted-foreground">
                    {t('runs', 'publishedBefore').replace('{{value}}', answerText(publishedBefore, row.field) ?? '')}
                  </span>
                  {leftEmptyBy.length > 0 ? (
                    <span className="text-xs text-muted-foreground">
                      {t('runs', 'leftEmptyBy').replace('{{names}}', leftEmptyBy.map((id) => reviewerName(reviewerLabelById, id)).join(', '))}
                    </span>
                  ) : null}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    aria-label={t('consensus', 'putBackAria').replace('{{question}}', row.fieldLabel)}
                    onClick={() => void onManualOverride({
                      instanceId: row.instanceId,
                      fieldId: row.field.id,
                      value: publishedBefore,
                      rationale: t('consensus', 'putBackRationale'),
                    })}
                  >
                    {t('consensus', 'putBack')}
                  </Button>
                </>
              ) : null}
              {showActions && !overrideOpen ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => setOverrideOpen(true)}
                  data-testid={`consensus-override-toggle-${row.coordKey}`}
                >
                  {t('consensus', 'overrideAction')}
                </Button>
              ) : null}
              {editing && !overrideOpen ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={close}
                  data-testid={`consensus-cancel-edit-${row.coordKey}`}
                >
                  {t('consensus', 'cancel')}
                </Button>
              ) : null}
            </div>
          )}
        </td>
      </tr>
      {overrideOpen ? (
        <tr className="block @[40rem]/compare:table-row">
          <td colSpan={columnCount} className="block pb-3 @[40rem]/compare:table-cell @[40rem]/compare:px-3">
            <ConsensusOverrideEditor
              coordKey={row.coordKey}
              field={toEditorField(row.field)}
              disabled={disabled}
              initialValue={overrideSeed}
              initialRationale={resolved?.rationale ?? undefined}
              onCancel={close}
              onPublish={async (value, rationale) => {
                await onManualOverride({
                  instanceId: row.instanceId,
                  fieldId: row.field.id,
                  value,
                  rationale,
                });
                close();
              }}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}
