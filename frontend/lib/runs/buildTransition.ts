/**
 * The StageTransition for the run header's PrimaryAction, for both kinds
 * (ADR-0018: QA mirrors extraction): whoever fills the form signals readiness
 * during EXTRACT, an arbitrator opens CONSENSUS (a real, visitable stage —
 * never skipped), and publishing only happens from inside consensus.
 *
 * An arbitrator may also fill the form. Then finishing their own work comes
 * first, and starting consensus waits in More options (`canStartConsensus`).
 */
import { t } from '@/lib/copy';
import type { RunScreenKind } from '@/lib/runs/runScreenKind';
import type { ExtractionRunStage } from '@/types/ai-extraction';
import type { RunViewResponse } from '@/hooks/runs/types';
import type { StageTransition } from '@/components/runs/header/RunHeaderContext';

export interface BuildTransitionArgs {
  kind: RunScreenKind;
  stage: ExtractionRunStage | null;
  canResolveConflicts: boolean;
  /** The caller may answer the form, so the server takes their Mark ready. */
  canReview: boolean;
  /** The server's word about the others on this article. `none`: Finish publishes too. `left`: what
   * somebody who can no longer answer wrote is compared first. Null: not for the caller to know. */
  others: RunViewResponse['others'];
  /** The caller's own form. */
  own: {
    isReady: boolean;
    hasAnswers: boolean;
    /** Required fields still empty. Always 0 for quality assessment: its questions never block Finish. */
    left: number;
    /** Published before a reopen and not on the form: Finish offers to keep them. */
    toKeep: number;
  };
  /** How many reviewers finished. */
  readyCount: number;
  /**
   * The run's own state, whoever answered (`deriveConsensusResolution`), never
   * the caller's form: an arbitrator who adopted peers' answers has an empty
   * form and a complete run. Mirrors the server's finalize gates.
   */
  consensus: { nothingRecorded: boolean; conflictCount: number; requiredGapCount: number };
  /** Finishes the caller's form, and publishes it when nobody else works on the article. */
  onFinish: () => void | Promise<void>;
  onStartConsensus: () => void | Promise<void>;
  /** Publish every agreed value, then finalize (ADR-0015). */
  onApproveFinalize: () => void | Promise<void>;
  /** Blocked Finish: take the person to the next empty field. */
  onFinishBlocked: () => void;
  /** Blocked Approve: say the gate's own reason, the one the tooltip shows. */
  onApproveBlocked: (reason: string) => void;
}

const count = (text: string, n: number) => text.replace('{{count}}', String(n));

/** Whether Finish comes before Start consensus for someone who can do both. */
function finishComesFirst({ canReview, own, others, readyCount }: BuildTransitionArgs): boolean {
  return canReview && others !== 'left' && !own.isReady && (own.hasAnswers || readyCount === 0);
}

function finish({ kind, own, others, onFinish, onFinishBlocked }: BuildTransitionArgs): StageTransition {
  const alone = others === 'none';
  const qa = kind === 'qa';
  const label = alone ? t('runs', 'finishAndPublish') : own.isReady
    ? (qa ? t('qa', 'runHeaderAssessmentFinished') : t('extraction', 'runHeaderExtractionFinished'))
    : (qa ? t('qa', 'runHeaderFinishAssessment') : t('extraction', 'runHeaderFinishExtraction'));
  const narrowLabel = alone ? undefined : own.isReady ? t('runs', 'finishedShort') : t('runs', 'finishShort');
  const step = { to: 'consensus', label, narrowLabel };
  // `to` names the display node only: finishing never advances the run.
  if (own.left > 0) {
    return { ...step, gate: { ok: false, reason: count(t('runs', 'finishBlocked'), own.left) }, onAdvance: onFinishBlocked };
  }
  if (alone && !own.hasAnswers && own.toKeep === 0) {
    return { ...step, gate: { ok: false, reason: t('runs', 'publishNothing') }, onAdvance: onFinishBlocked };
  }
  const tooltip = alone ? t('runs', 'finishAndPublishTooltip') : own.isReady ? t('runs', 'finishedTooltip') : t('runs', 'finishTooltip');
  return { ...step, tooltip, gate: { ok: true }, onAdvance: onFinish };
}

function approveBlockedReason({ kind, consensus }: BuildTransitionArgs): string | null {
  if (consensus.nothingRecorded) return t('runs', 'approveNothingRecorded');
  const reasons: string[] = [];
  if (consensus.conflictCount > 0) reasons.push(count(t('runs', 'approveConflicts'), consensus.conflictCount));
  if (consensus.requiredGapCount > 0) {
    // A QA run owes only the reasons for judgments changed by hand (lib/qa/rationaleGaps).
    const gaps = kind === 'qa' ? t('qa', 'approveReasonsOwed') : t('extraction', 'approveRequiredGaps');
    reasons.push(count(gaps, consensus.requiredGapCount));
  }
  return reasons.length > 0 ? reasons.join(' ') : null;
}

/** Null where the caller has no primary action. */
export function buildTransition(args: BuildTransitionArgs): StageTransition | null {
  const { stage, others, canResolveConflicts, canReview } = args;
  if (stage === 'extract') {
    if (canResolveConflicts && others !== 'none' && !finishComesFirst(args)) {
      return {
        to: 'consensus',
        label: t('extraction', 'runHeaderStartConsensus'),
        tooltip: t('extraction', 'runHeaderStartConsensusTooltip'),
        gate: { ok: true },
        onAdvance: args.onStartConsensus,
      };
    }
    return canReview ? finish(args) : null;
  }
  if (stage === 'consensus' && canResolveConflicts) {
    const label = t('extraction', 'configPublishButton');
    const reason = approveBlockedReason(args);
    if (reason !== null) {
      return { to: 'finalized', label, gate: { ok: false, reason }, onAdvance: () => args.onApproveBlocked(reason) };
    }
    return {
      to: 'finalized',
      label,
      tooltip: t('extraction', 'runHeaderApproveFinalizeTooltip'),
      gate: { ok: true },
      onAdvance: args.onApproveFinalize,
    };
  }
  return null;
}
