/**
 * The questions the run screen asks before a step that other people feel:
 * reopening a published article, finishing or starting consensus early, publishing with
 * something missing, and sending consensus work back. None is a gate — the
 * arbitrator may always go on (ADR-0015, ADR-0018) — they say the effect first.
 *
 * Literal t() calls throughout: the copy-key gate only sees literals.
 */
import { t } from '@/lib/copy';
import type { FormQuestion } from '@/lib/runs/nextGap';
import type { RunScreenKind } from '@/lib/runs/runScreenKind';

/** A sentence and the questions it speaks of, by name. */
export interface NamedLine {
  text: string;
  names: string[];
}

export interface RunQuestion {
  title: string;
  /** One short paragraph each. */
  lines: (string | NamedLine)[];
  confirmLabel: string;
  /** The way out, where "Cancel" would not say what then stands. */
  cancelLabel?: string;
  /** Going on deletes something. */
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
  /** The other ways on, beside the primary one. */
  others?: {
    label: string;
    onSelect: () => void | Promise<void>;
    /** It brings something on screen: it runs when the dialog has closed and given the focus back. */
    shows?: boolean;
  }[];
}

type QuestionText = Omit<RunQuestion, 'onConfirm' | 'others'>;

const counted = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('{{count}}', String(n)));

export function reopenRevisionQuestion(): QuestionText {
  return {
    title: t('runs', 'reopenRevisionTitle'),
    lines: [t('runs', 'reopenRevisionEffect'), t('runs', 'reopenRevisionKeep'), t('runs', 'reopenRevisionDrop')],
    confirmLabel: t('runs', 'reopenForRevision'),
  };
}

type Named = Pick<FormQuestion, 'label' | 'place'>;

const NAMED_AT_MOST = 5;

/** `count` can be more than the questions at hand: an entry that held a published answer may be gone. */
function named(text: string, questions: readonly Named[], count: number): NamedLine {
  const names = questions.slice(0, NAMED_AT_MOST)
    .map((q) => t('runs', 'questionAt').replace('{{field}}', q.label).replace('{{place}}', q.place));
  const more = count - names.length;
  return { text, names: more > 0 && names.length > 0 ? [...names, t('runs', 'andMore').replace('{{count}}', String(more))] : names };
}

/** What one person's Finish leaves open on their own form, in the order of the form. */
export interface FinishGaps {
  /** Published before the reopen, and with no answer on the form now. */
  unkept: readonly Named[];
  unkeptCount: number;
  /** Those of them that must have an answer: nothing goes on without it. */
  required: readonly Named[];
  /** Questions with no answer, those left out. */
  empty: readonly Named[];
  /** The form holds no answer at all, and this click would publish. */
  nothing: boolean;
}

/** The words of Finish; `publishes` when the same click publishes (a person alone). On a team a colleague
 * may still answer what is left out. Null when nothing is open. */
export function finishQuestion({ unkept, unkeptCount, required, empty, nothing }: FinishGaps, publishes: boolean): QuestionText | null {
  if (unkeptCount === 0 && empty.length === 0) return null;
  const lines: RunQuestion['lines'] = [];
  if (unkeptCount > 0) {
    lines.push(named(counted(unkeptCount, t('runs', 'finishUnkeptOne'), t('runs', 'finishUnkept')), unkept, unkeptCount));
  }
  if (empty.length > 0) {
    lines.push(named(unkeptCount > 0
      ? counted(empty.length, t('runs', 'finishEmptyTooOne'), t('runs', 'finishEmptyToo'))
      : counted(empty.length, t('runs', 'finishEmptyOne'), t('runs', 'finishEmpty')), empty, empty.length));
  }
  if (required.length > 0) {
    lines.push(named(publishes
      ? counted(required.length, t('runs', 'publishRequiredOne'), t('runs', 'publishRequired'))
      : counted(required.length, t('runs', 'finishRequiredOne'), t('runs', 'finishRequired')), required, required.length));
  } else if (nothing) lines.push(t('runs', 'publishNothing'));
  else if (unkeptCount > 0) lines.push(publishes ? t('runs', 'finishUnkeptEffect') : t('runs', 'finishUnkeptTeamEffect'));
  else lines.push(publishes ? t('runs', 'finishPublishEffect') : t('runs', 'finishEffect'));
  const keep = publishes ? t('runs', 'publishKeep') : t('runs', 'finishKeep');
  const anyway = publishes ? t('runs', 'publishAnyway') : t('runs', 'finishAnyway');
  return {
    title: publishes ? t('runs', 'finishPublishTitle') : t('runs', 'finishTitle'),
    lines,
    confirmLabel: unkeptCount > 0 ? keep : anyway,
  };
}

/** Null when every expected reviewer is ready. The count is all it says about them (blind review).
 * `othersLeft`: whoever else worked here can no longer answer, which is why this person compares. */
export function startConsensusQuestion(kind: RunScreenKind, p: { ready: number; expected: number; othersLeft: boolean }): QuestionText | null {
  const effect = kind === 'qa' ? t('qa', 'startConsensusEffect') : t('runs', 'startConsensusEffect');
  if (p.othersLeft) {
    return {
      title: t('runs', 'othersLeftTitle'),
      lines: [t('runs', 'othersLeftEffect'), effect],
      confirmLabel: t('extraction', 'runHeaderStartConsensus'),
    };
  }
  if (p.ready >= p.expected) return null;
  return {
    title: t('runs', 'startConsensusTitle'),
    lines: [
      t('runs', 'startConsensusReady').replace('{{ready}}', String(p.ready)).replace('{{total}}', String(p.expected)),
      effect,
    ],
    confirmLabel: t('extraction', 'runHeaderStartConsensus'),
  };
}

/** Null when nothing is missing. */
export function finalizeQuestion(p: {
  /** Of the people the run waits for, how many answered. Null: not known, or nobody else to wait for. */
  answered: number | null;
  expected: number;
  singleFiller: number;
  /** Required questions nobody answered (quality assessment has no gate on them). */
  unanswered: number;
  /** Published before the reopen, and with no answer now. */
  dropped: number;
  /** Answers this person is writing for a question and has not used yet. */
  unused: number;
}): QuestionText | null {
  const lines: string[] = [];
  if (p.unused > 0) lines.push(counted(p.unused, t('runs', 'finalizeUnusedOne'), t('runs', 'finalizeUnused')));
  if (p.dropped > 0) lines.push(counted(p.dropped, t('runs', 'finalizeDroppedOne'), t('runs', 'finalizeDropped')));
  if (p.unanswered > 0) lines.push(t('runs', 'finalizeUnanswered').replace('{{count}}', String(p.unanswered)));
  if (p.answered !== null && p.answered < p.expected) {
    lines.push(t('runs', 'finalizeMissingReviewers')
      .replace('{{count}}', String(p.answered)).replace('{{total}}', String(p.expected)));
  }
  if (p.singleFiller > 0) lines.push(t('runs', 'finalizeSingleFiller').replace('{{count}}', String(p.singleFiller)));
  if (lines.length === 0) return null;
  return {
    title: t('runs', 'finalizeTitle'),
    lines,
    confirmLabel: p.dropped > 0 ? t('runs', 'publishWithout') : t('extraction', 'configPublishButton'),
  };
}

/** Somebody settled the question after this person's page read it. Null stands for no answer. */
export function settledMeanwhileQuestion(p: {
  question: string;
  theirs: string | null;
  theirReason: string | null;
  mine: string | null;
}): QuestionText {
  const none = t('shared', 'compareNoValue');
  return {
    title: t('runs', 'settledMeanwhileTitle'),
    lines: [
      p.question,
      t('runs', 'settledMeanwhileNow').replace('{{value}}', p.theirs ?? none),
      ...(p.theirReason ? [t('runs', 'settledMeanwhileReason').replace('{{reason}}', p.theirReason)] : []),
      t('runs', 'settledMeanwhileYours').replace('{{value}}', p.mine ?? none),
    ],
    confirmLabel: t('runs', 'settledMeanwhileUseMine'),
    cancelLabel: t('runs', 'settledMeanwhileKeep'),
  };
}

/** `resolvedCount`: the consensus decisions that going back deletes. */
export function reopenToExtractQuestion(kind: RunScreenKind, resolvedCount: number): QuestionText {
  const discards = resolvedCount > 0;
  const title = kind === 'qa' ? t('qa', 'reopenAssessmentTitle') : t('extraction', 'reopenExtractionTitle');
  const discard = kind === 'qa' ? t('qa', 'reopenAssessmentBodyDiscard') : t('extraction', 'reopenExtractionBodyDiscard');
  return {
    title,
    lines: [discards ? discard.replace('{{count}}', String(resolvedCount)) : t('extraction', 'reopenExtractionBodyClean')],
    confirmLabel: discards ? t('extraction', 'reopenExtractionConfirmDiscard') : t('runs', 'reopenForRevision'),
    destructive: discards,
  };
}
