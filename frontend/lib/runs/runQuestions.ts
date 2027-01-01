/**
 * The questions the run screen asks before a step that other people feel:
 * reopening a published article, finishing or starting consensus early, publishing with
 * something missing, and sending consensus work back. None is a gate — the
 * arbitrator may always go on (ADR-0015, ADR-0018) — they say the effect first.
 *
 * Literal t() calls throughout: the copy-key gate only sees literals.
 */
import { t } from '@/lib/copy';
import type { RunScreenKind } from '@/lib/runs/runScreenKind';

export interface RunQuestion {
  title: string;
  /** One short paragraph each. */
  lines: string[];
  confirmLabel: string;
  /** Going on deletes something. */
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
}

type QuestionText = Omit<RunQuestion, 'onConfirm'>;

export function reopenRevisionQuestion(): QuestionText {
  return {
    title: t('runs', 'reopenRevisionTitle'),
    lines: [t('runs', 'reopenRevisionEffect'), t('runs', 'reopenRevisionKeep')],
    confirmLabel: t('runs', 'reopenRevisionConfirm'),
  };
}

/** Null when the caller's own form has no required question left. */
export function finishQuestion(p: { left: number }): QuestionText | null {
  if (p.left === 0) return null;
  return {
    title: t('runs', 'finishTitle'),
    lines: [t('runs', 'finishLeft').replace('{{count}}', String(p.left)), t('runs', 'finishEffect')],
    confirmLabel: t('runs', 'finishConfirm'),
  };
}

/** Null when every expected reviewer is ready. The count is all it says about them (blind review). */
export function startConsensusQuestion(p: { ready: number; expected: number }): QuestionText | null {
  if (p.ready >= p.expected) return null;
  return {
    title: t('runs', 'startConsensusTitle'),
    lines: [
      t('runs', 'startConsensusReady').replace('{{ready}}', String(p.ready)).replace('{{total}}', String(p.expected)),
      t('runs', 'startConsensusEffect'),
    ],
    confirmLabel: t('extraction', 'runHeaderStartConsensus'),
  };
}

/** Null when nothing is missing. */
export function finalizeQuestion(p: {
  participants: number;
  expected: number;
  singleFiller: number;
  /** Required questions nobody answered (quality assessment has no gate on them). */
  unanswered: number;
}): QuestionText | null {
  const lines: string[] = [];
  if (p.unanswered > 0) lines.push(t('runs', 'finalizeUnanswered').replace('{{count}}', String(p.unanswered)));
  if (p.participants < p.expected) {
    lines.push(t('runs', 'finalizeMissingReviewers')
      .replace('{{count}}', String(p.participants)).replace('{{total}}', String(p.expected)));
  }
  if (p.singleFiller > 0) lines.push(t('runs', 'finalizeSingleFiller').replace('{{count}}', String(p.singleFiller)));
  if (lines.length === 0) return null;
  return { title: t('runs', 'finalizeTitle'), lines, confirmLabel: t('runs', 'finalizeConfirm') };
}

/** `resolvedCount`: the consensus decisions that going back deletes. */
export function reopenToExtractQuestion(kind: RunScreenKind, resolvedCount: number): QuestionText {
  const discards = resolvedCount > 0;
  const title = kind === 'qa' ? t('qa', 'reopenAssessmentTitle') : t('extraction', 'reopenExtractionTitle');
  const discard = kind === 'qa' ? t('qa', 'reopenAssessmentBodyDiscard') : t('extraction', 'reopenExtractionBodyDiscard');
  const clean = kind === 'qa' ? t('qa', 'reopenAssessmentBodyClean') : t('extraction', 'reopenExtractionBodyClean');
  return {
    title,
    lines: [discards ? discard.replace('{{count}}', String(resolvedCount)) : clean],
    confirmLabel: discards ? t('extraction', 'reopenExtractionConfirmDiscard') : t('extraction', 'reopenExtractionConfirmClean'),
    destructive: discards,
  };
}
