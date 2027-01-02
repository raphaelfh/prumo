/**
 * The cells the two comparison tables share: the question's label with its AI
 * trace, a reviewer's column header, and one reviewer's answer.
 */
import type { ReactNode } from 'react';

import { FieldAITrace } from '@/components/runs/FieldAITrace';
import type { ComparisonField, ConsensusTraceContext } from '@/components/runs/RunReviewerComparison';
import { STACKED } from '@/components/runs/stackedTable';
import type { ReviewerDecisionResponse } from '@/hooks/runs/types';
import { t } from '@/lib/copy';
import { buildPeerAdoptionMap } from '@/lib/runs/adoption';
import { answerText } from '@/lib/runs/answerText';
import { coordKey } from '@/lib/runs/coord';

/**
 * Build the per-field trace slot (D1) for one coord. Renders the endorsement-
 * neutral `FieldAITrace` iff the coord has an AI proposal; silent otherwise.
 * Field-level cross-marks include the caller's own adoption (D6) and are gated
 * to self when peer identity is hidden (blind fail-closed).
 */
function fieldTraceSlot(
  aiTrace: ConsensusTraceContext | undefined,
  instanceId: string,
  field: ComparisonField,
  peers: ReviewerDecisionResponse[],
  reviewerLabelById: Record<string, string>,
): ReactNode {
  if (!aiTrace) return null;
  const key = coordKey(instanceId, field.id);
  const hasAISuggestion = aiTrace.aiSuggestions ? !!aiTrace.aiSuggestions[key] : null;
  // Fail fast before building the peer-adoption map: most coords have no AI
  // proposal, and FieldAITrace renders nothing for them anyway.
  if (hasAISuggestion !== true) return null;
  const marks = buildPeerAdoptionMap(
    peers,
    reviewerLabelById,
    aiTrace.showPeerIdentity ? undefined : { onlyReviewerId: aiTrace.currentUserId },
  );
  return (
    <FieldAITrace
      instanceId={instanceId}
      fieldId={field.id}
      field={field}
      articleId={aiTrace.articleId}
      getHistory={aiTrace.getHistory}
      adoptionByProposalId={marks}
      hasAISuggestion={hasAISuggestion}
    />
  );
}

/**
 * Shared field-label cell (D4) for both the read-only and resolve branches.
 * The eyebrow + label markup is byte-identical to the pre-refactor cells when
 * no `traceSlot` is passed (extract/assess mounts stay unchanged); the trace
 * icon trails the label text only (never the eyebrow), and the label keeps
 * `min-w-0 truncate` alongside the shrink-0 icon (D9).
 */
export function FieldLabelCell({
  entityLabel,
  fieldLabel,
  instanceId,
  field,
  peers,
  reviewerLabelById,
  aiTrace,
}: {
  entityLabel: string;
  fieldLabel: string;
  instanceId: string;
  field: ComparisonField;
  peers: ReviewerDecisionResponse[];
  reviewerLabelById: Record<string, string>;
  aiTrace?: ConsensusTraceContext;
}) {
  const traceSlot = fieldTraceSlot(aiTrace, instanceId, field, peers, reviewerLabelById);
  return (
    <th scope="row" className={STACKED.question}>
      {/* A section named like its only question would print the same words twice. */}
      {entityLabel.trim().toLowerCase() !== fieldLabel.trim().toLowerCase() && (
        <span className="block text-[11px] uppercase tracking-wide text-muted-foreground/70">
          {entityLabel}
        </span>
      )}
      {traceSlot ? (
        <span className="flex items-center gap-1">
          <span className="min-w-0 @[40rem]/compare:truncate">{fieldLabel}</span>
          {traceSlot}
        </span>
      ) : (
        fieldLabel
      )}
    </th>
  );
}

/** One answer (or the published one), or the quiet dash when there is none. */
export function Answer({ value, field }: { value: unknown; field: ComparisonField }) {
  return <span className="whitespace-pre-wrap">{answerText(value, field) ?? t('shared', 'compareNoValue')}</span>;
}

/** What one reviewer answered; a refused AI answer is said in words. */
export function ReviewerAnswer({ decision, field }: {
  decision: ReviewerDecisionResponse | undefined;
  field: ComparisonField;
}) {
  if (decision?.decision === 'reject') {
    return <span className="text-xs italic text-muted-foreground">{t('shared', 'compareRejected')}</span>;
  }
  return <Answer value={decision?.value} field={field} />;
}

export function ReviewerColumnHeader({ name, avatar }: { name: string; avatar: string | null | undefined }) {
  return (
    <th className="px-3 py-2 font-medium">
      <span className="flex items-center gap-1.5">
        {avatar ? <img src={avatar} alt="" className="h-4 w-4 rounded-full" /> : null}
        {name}
      </span>
    </th>
  );
}
