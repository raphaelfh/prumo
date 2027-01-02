/**
 * Shared side-by-side reviewer comparison, driven entirely by `runDetail`.
 *
 * Used by BOTH the extraction and QA screens. Rows are `(instance, field)`
 * coordinates grouped by entity_type (section / QA domain) → instance; columns
 * are one per reviewer who has a decision on the run (plus "You" in read-only
 * mode). The peer data comes from `reviewerSummary.decisionsByCoord` (already
 * server-blinded via the typed `/runs/{id}/view`), so when the caller is blind
 * there are simply no peer columns — no separate fetch, no direct Supabase read.
 *
 * Two modes:
 *   · **read-only** (no `resolution` prop) — the compare surface of every other
 *     stage: what the form shows first (the caller's answers as "You", or once
 *     finalized what was published), then the reviewers, no actions. Finalized,
 *     the caller is one of those reviewers, as "You", only if they answered.
 *   · **resolve** (`resolution` prop) — the consensus stage: no "You" column, a
 *     trailing "Consensus" column, filter chips, per-row adopt ("Use this
 *     value") + a typed override editor, and a resolved-value summary. Still
 *     presentational — every mutation is a caller callback.
 *
 * Peer decisions, the caller's own values and the AI suggestions are all keyed
 * by `coordKey` (lib/runs/coord).
 */

import { Answer, FieldLabelCell, ReviewerAnswer, ReviewerColumnHeader } from '@/components/runs/ComparisonCells';
import { ConsensusResolveTable } from '@/components/runs/ConsensusResolveTable';
import type { ReviewerDecisionResponse } from '@/hooks/runs/types';
import type { ConsensusDrafts } from '@/hooks/runs/useConsensusDrafts';
import { t } from '@/lib/copy';
import { answerText } from '@/lib/runs/answerText';
import { coordKey, type Coord } from '@/lib/runs/coord';
import { entryLabel } from '@/lib/runs/entryLabel';
import type { ConsensusResolutionView } from '@/lib/runs/reconciliation';
import { reviewerName } from '@/lib/runs/reviewerName';
import type { AISuggestion, AISuggestionHistoryItem } from '@/types/ai-extraction';
import { STACKED } from '@/components/runs/stackedTable';
import { cn } from '@/lib/utils';

export interface ComparisonField {
  id: string;
  label?: string | null;
  name?: string | null;
  // Editor-relevant template attributes (present when the caller has them;
  // absent ⇒ the resolve-mode override editor falls back to a text input).
  field_type?: string;
  allowed_values?: unknown;
  unit?: string | null;
  allowed_units?: string[] | null;
  allow_other?: boolean;
  other_label?: string | null;
  other_placeholder?: string | null;
  /** ADR-0016 disposition flags — gate the shared DispositionRow in the override
   *  editor. Absent `allows_no_information` ⇒ ON (pre-0062 behaviour). */
  allows_no_information?: boolean;
  allows_not_applicable?: boolean;
  allows_not_evaluated?: boolean;
}

export interface ComparisonEntityType {
  id: string;
  label?: string | null;
  name?: string | null;
  fields: ComparisonField[];
}

export interface ComparisonInstance {
  id: string;
  entity_type_id: string;
  parent_instance_id?: string | null;
  label?: string | null;
}

/**
 * Consensus AI-trace wiring (spec 2026-07-09 D2): everything the per-field
 * (`FieldAITrace`) and per-cell (`ReviewerAITrace`) traces need. A single
 * top-level channel on `RunReviewerComparison` — passed UNCONDITIONALLY by the
 * consensus panel (both resolve and read-only surfaces consume it), never
 * nested under `resolution`. Adding this while leaving a second copy on
 * `resolution` would be the parallel-path anti-pattern — so `resolution` no
 * longer carries a trace.
 */
export interface ConsensusTraceContext {
  articleId: string;
  getHistory: (instanceId: string, fieldId: string) => Promise<AISuggestionHistoryItem[]>;
  /**
   * Screen's suggestions map keyed by `coordKey` — the
   * AI-existence signal. `null` while suggestions are loading/failed so a
   * transient error can't mislabel a coord as having no AI.
   */
  aiSuggestions: Record<string, AISuggestion> | null;
  /**
   * Whether peer identity may be revealed (`peers_revealed || canSeeOthers`).
   * When false, field-level cross-marks collapse to the caller's own (server
   * already strips peer rows — this is the second, fail-closed layer for blind
   * review, matching the ran-by header's gate).
   */
  showPeerIdentity: boolean;
  /** The caller's own reviewer id — the mark kept when peer identity is hidden. */
  currentUserId: string | null;
}

/** Answers published before the reopen, with no answer in their place now. */
export interface DroppedPublished {
  /** Every value published before, by `coordKey`. */
  before: Record<string, unknown>;
  coords: Coord[];
  /** Who cleared their answer, by `coordKey`. */
  leftEmptyBy: ReadonlyMap<string, readonly string[]>;
  /** Counts the asks to see them: each one shows them and goes to the first. */
  shown: number;
}

/**
 * Resolve-mode wiring. Absent ⇒ read-only compare (unchanged). `view` comes
 * from `deriveConsensusResolution`; the callbacks are the
 * page's consensus mutations (which envelope the value + refetch).
 */
export interface ComparisonResolution {
  view: ConsensusResolutionView;
  /** What publishing now would drop; absent outside a reopened article. */
  dropped?: DroppedPublished;
  disabled: boolean;
  peersRevealed: boolean;
  /** What the person is writing for a question and has not used yet. */
  drafts: ConsensusDrafts;
  /** `seen`: the consensus decision the table shows for the question, null when it shows none. A refusal is
   * said by the caller, and never rejects. */
  onSelectExisting: (coord: Coord, seen: string | null, decisionId: string) => Promise<void> | void;
  /** value = form-shaped editor output or the flat marker (caller envelopes it). `stored` hears that it was saved. */
  onManualOverride: (
    coord: Coord,
    seen: string | null,
    written: { value: unknown; rationale: string },
    stored?: () => void,
  ) => Promise<void> | void;
}

export interface RunReviewerComparisonProps {
  /** `coordKey` → latest decision per distinct reviewer. */
  decisionsByCoord: Map<string, ReviewerDecisionResponse[]>;
  entityTypes: ComparisonEntityType[];
  instances: ComparisonInstance[];
  /** What the form shows, by `coordKey`: the caller's answers, or what was published once `finalized`. Read-only mode only. */
  formValues: Record<string, unknown>;
  /** The caller's answers that were refused, by `coordKey`: shown beside the stored one, as not saved. */
  refused?: Readonly<Record<string, unknown>>;
  finalized: boolean;
  /** The caller, named "You" in read-only mode. */
  currentUserId: string | null;
  reviewerLabelById: Record<string, string>;
  reviewerAvatarById: Record<string, string | null | undefined>;
  /** When present, the surface renders in resolve mode (consensus stage). */
  resolution?: ComparisonResolution;
  /**
   * Consensus AI-trace channel (D2). Passed unconditionally by the consensus
   * panel; drives the per-field trace on BOTH the resolve and read-only
   * branches, plus the retained per-cell trace in resolve mode. Omitted by the
   * extract/assess compare mounts, which keep no trace affordances.
   */
  aiTrace?: ConsensusTraceContext;
}


export function RunReviewerComparison({
  decisionsByCoord,
  entityTypes,
  instances,
  formValues,
  refused = {},
  finalized,
  reviewerLabelById,
  reviewerAvatarById,
  currentUserId,
  resolution,
  aiTrace,
}: RunReviewerComparisonProps) {
  // Columns = distinct reviewers who have any decision on the run (sorted for
  // stable order, the caller first). Empty ⇒ caller is blind / nobody else
  // decided. Before publication the caller's answers are the form's column.
  const reviewerIds = [
    ...new Set([...decisionsByCoord.values()].flat().map((d) => d.reviewer_id)),
  ].filter((id) => resolution || finalized || id !== currentUserId).sort();
  const columns = [...reviewerIds].sort((a, b) => Number(b === currentUserId) - Number(a === currentUserId));

  // Read-only mode with no peers: nothing to compare — UNLESS a trace context
  // is present, in which case a non-resolver/viewer at consensus must still see
  // the per-field AI trace on the field rows (the feature's core justification).
  // In resolve mode we always render (required gaps must show on a solo run).
  if (!resolution && !aiTrace && reviewerIds.length === 0) {
    return (
      <div className="p-8 text-center" data-testid="run-reviewer-comparison-empty">
        <p className="text-sm font-medium text-foreground">{t('shared', 'compareNoPeers')}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t('shared', 'compareNoPeersDesc')}</p>
      </div>
    );
  }

  const instancesByEntityType = new Map<string, ComparisonInstance[]>();
  for (const inst of instances) {
    const list = instancesByEntityType.get(inst.entity_type_id) ?? [];
    list.push(inst);
    instancesByEntityType.set(inst.entity_type_id, list);
  }

  if (resolution) {
    return (
      <ConsensusResolveTable
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypes}
        instancesByEntityType={instancesByEntityType}
        reviewerIds={reviewerIds}
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
        resolution={resolution}
        aiTrace={aiTrace}
      />
    );
  }

  const columnName = (id: string) =>
    id === currentUserId ? t('shared', 'youLabel') : reviewerName(reviewerLabelById, id);
  const formColumn = t('shared', finalized ? 'comparePublished' : 'youLabel');

  return (
    <div className={cn('overflow-x-auto', STACKED.pane)} data-testid="run-reviewer-comparison">
      <table className={STACKED.table}>
        <thead className={STACKED.head}>
          <tr className="border-b border-border/60 text-left">
            <th className="py-2 pr-4 font-medium text-muted-foreground">{t('shared', 'fieldLabel')}</th>
            <th className="px-3 py-2 font-medium">{formColumn}</th>
            {columns.map((rid) => (
              <ReviewerColumnHeader
                key={rid}
                name={columnName(rid)}
                avatar={reviewerAvatarById[rid]}
              />
            ))}
          </tr>
        </thead>
        <tbody className={STACKED.body}>
          {entityTypes.map((et) =>
            (instancesByEntityType.get(et.id) ?? []).map((inst) =>
              et.fields.map((field) => {
                const peers = decisionsByCoord.get(coordKey(inst.id, field.id)) ?? [];
                const fieldLabel = field.label ?? field.name ?? field.id;
                const entityLabel = entryLabel(et, inst);
                return (
                  <tr
                    key={coordKey(inst.id, field.id)}
                    className={STACKED.row}
                  >
                    <FieldLabelCell
                      entityLabel={entityLabel}
                      fieldLabel={fieldLabel}
                      instanceId={inst.id}
                      field={field}
                      peers={peers}
                      reviewerLabelById={reviewerLabelById}
                      aiTrace={aiTrace}
                    />
                    <td data-label={formColumn} className={STACKED.cell}>
                      <Answer value={formValues[coordKey(inst.id, field.id)]} field={field} />
                      {coordKey(inst.id, field.id) in refused && (
                        <span className="mt-0.5 block text-xs text-destructive">
                          {t('consensus', 'answerRefused').replace('{{value}}', () =>
                            answerText(refused[coordKey(inst.id, field.id)], field) ?? t('shared', 'compareNoValue'))}
                        </span>
                      )}
                    </td>
                    {columns.map((rid) => (
                      <td key={rid} data-label={columnName(rid)} className={STACKED.cell}>
                        <ReviewerAnswer decision={peers.find((d) => d.reviewer_id === rid)} field={field} />
                      </td>
                    ))}
                  </tr>
                );
              }),
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
