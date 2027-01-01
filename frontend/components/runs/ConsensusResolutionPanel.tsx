/**
 * Consensus resolution panel — the consensus-stage surface for BOTH the
 * extraction and QA screens: the shared compare table in resolve mode, over the
 * resolution state the lifecycle hook derives. The header owns
 * "Publish".
 *
 * Presentational-by-composition: the only IO is the caller's mutation callbacks.
 */
import {
  RunReviewerComparison,
  type ComparisonEntityType,
  type ComparisonInstance,
  type ConsensusTraceContext,
  type DroppedPublished,
} from '@/components/runs/RunReviewerComparison';
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { t } from '@/lib/copy';
import type { ConsensusResolutionView } from '@/lib/runs/reconciliation';

import type { ReviewerSummary } from '@/hooks/runs/useReviewerSummary';

export interface ConsensusResolutionPanelProps {
  resolution: ConsensusResolutionView;
  summary: ReviewerSummary;
  entityTypes: ComparisonEntityType[];
  instances: ComparisonInstance[];
  /** The caller's form, by `coordKey`: the read-only fallback's "You" column. */
  formValues: Record<string, unknown>;
  reviewerLabelById: Record<string, string>;
  reviewerAvatarById: Record<string, string | null | undefined>;
  isResolving: boolean;
  dropped?: DroppedPublished;
  peersRevealed: boolean;
  /** Whether this caller may resolve (arbitrator for extraction; reviewer for QA). */
  canResolve: boolean;
  /** Consensus AI-trace wiring (spec 2026-07-09 D2); forwarded UNCONDITIONALLY
   *  as a top-level channel so the per-field trace reaches non-resolvers/viewers
   *  too — only the resolve chrome stays gated behind `canResolve`. */
  aiTrace?: ConsensusTraceContext;
  onSelectExisting: (p: {
    instanceId: string;
    fieldId: string;
    decisionId: string;
  }) => Promise<void> | void;
  onManualOverride: (p: {
    instanceId: string;
    fieldId: string;
    value: unknown;
    rationale: string;
  }) => Promise<void> | void;
}

export function ConsensusResolutionPanel({
  resolution,
  summary,
  entityTypes,
  instances,
  formValues,
  reviewerLabelById,
  reviewerAvatarById,
  isResolving,
  dropped,
  peersRevealed,
  canResolve,
  aiTrace,
  onSelectExisting,
  onManualOverride,
}: ConsensusResolutionPanelProps) {
  // A viewer, or a reviewer who gave no answer, sees nobody's: an empty column would say that there are none.
  const nothingToRead =
    !canResolve && summary.decisionsByCoord.size === 0 && Object.values(formValues).every(isValueEmpty);
  const hasSuggestions = Object.keys(aiTrace?.aiSuggestions ?? {}).length > 0;
  return (
    <div className="space-y-4 p-4" data-testid="consensus-panel">
      {nothingToRead && <p className="text-sm text-muted-foreground">{t('consensus', 'waitForPublished')}</p>}
      {(!nothingToRead || hasSuggestions) && <RunReviewerComparison
        decisionsByCoord={summary.decisionsByCoord}
        entityTypes={entityTypes}
        instances={instances}
        formValues={formValues}
        finalized={false}
        currentUserId={aiTrace?.currentUserId ?? null}
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
        aiTrace={aiTrace}
        resolution={
          canResolve
            ? {
                view: resolution,
                dropped,
                disabled: isResolving,
                peersRevealed,
                onSelectExisting,
                onManualOverride,
              }
            : undefined
        }
      />}
    </div>
  );
}
