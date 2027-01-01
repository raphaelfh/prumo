/**
 * What the reading screen offers on a record that was opened by its address, from the server's read
 * of it. `can_change` wins over `can_resolve`: my own answer is given again as an answer, so that it
 * can still be undone and changed later. The sentence of a record that takes nothing uses only what
 * the caller already sees: it is the same whether or not a colleague has answered.
 *
 * `settle` is how a record that the AI put in To resolve is settled, which the record itself never says.
 * There Keep has to be stored. Served before the record changed, it counts no more.
 *
 * What the AI decided alone is no answer: over it the person gives a first one, until full text has one.
 *
 * Full text passes whether the record has a PDF. It has no Maybe; without a PDF the one new answer
 * is Not retrieved, and what stands can still be kept. There every closed record says why.
 */
import type {Answer} from '@/components/screening/title/AnswerMark';
import {t} from '@/lib/copy';
import type {RuledOn} from '@/lib/screening/answerQueueTypes';
import {hasFullTextStep, whoDecides} from '@/lib/screening/home';
import type {ScreeningAiSettle} from '@/services/screeningAiService';
import type {ScreeningAssignmentRead, ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

/** What a title/abstract record offers, in the order of the bar. */
export const TITLE_ANSWERS: readonly Answer[] = ['exclude', 'maybe', 'include'];

/** `offered` is left out at title/abstract, where the bar has its own; `reason` only with an Exclude kept. */
export type RecordMode =
  | {is: 'answer'; offered?: readonly Answer[]}
  /** `keep`: the answer that stands. `confirms`: its id, where Keep stores it anew. */
  | {is: 'change'; keep: Answer; offered?: readonly Answer[]; reason?: string; confirms?: string}
  /** A ruling `on` the decisions shown, and on what was agreed before, which is `keep`. */
  | {is: 'settle'; keep: Answer | undefined; offered: readonly Answer[]; on: RuledOn; reason?: string}
  /** `sentence`: why my answer cannot change; null at title/abstract where I gave none. */
  | {is: 'read_only'; sentence: string | null};

/** Whether there is a PDF to read: once the files are read they alone decide; until then, and when that read fails, the list's row does. */
export function hasMainPdf(files: readonly {fileRole: string}[] | undefined, row: {has_pdf: boolean}): boolean {
  return files ? files.some((file) => file.fileRole === 'MAIN') : row.has_pdf;
}

/** What a full-text record of mine offers: a PDF opens Exclude and Include; without one, Not retrieved. */
export function atFullText(hasPdf: boolean, keep?: Answer): Answer[] {
  const order = ['exclude', 'not_retrieved', 'include'] as const;
  return order.filter((answer) => answer === keep || (answer === 'not_retrieved') !== hasPdf);
}

/** Not retrieved belongs to full text. */
const asAnswer = (decision: ScreeningRecordRow['outcome'] | undefined): Answer | undefined =>
  decision && decision !== 'not_retrieved' ? decision : undefined;

const withReason = (keep: Answer | undefined, reason: string | null | undefined) =>
  keep === 'exclude' && reason ? {reason} : {};

function whyClosedAtFullText(read: ScreeningAssignmentRead, config: ScreeningConfigRead): string {
  if (!config.can_review) return t('screeningRead', 'closedViewer');
  if (read.outcome?.kind === 'consensus') return t('screeningRead', 'closedAgreed');
  if (!read.my_decision) return t('screeningRead', 'closedOthers');
  if (whoDecides(config).full_text === 'two_people') return t('screeningRead', 'closedTwoPeople');
  return t('screeningRead', 'closedAnswer');
}

function whyClosed(read: ScreeningAssignmentRead, config: ScreeningConfigRead): string | null {
  const kind = read.outcome?.kind;
  if (config.can_review && kind === 'ai') return t('screeningRead', 'closedFullText');
  if (!read.my_decision) return null;
  if (config.can_review && whoDecides(config).title_abstract === 'two_people') return t('screeningRead', 'closedTwoPeople');
  if (config.can_review && (kind === 'solo' || kind === 'arbitrated')) {
    return t('screeningRead', 'closedFullText');
  }
  return t('screeningRead', 'closedAnswer');
}

/** Whether `settle` was served for the record as `read` has it. */
export const isDoorOf = (settle: ScreeningAiSettle, read: ScreeningAssignmentRead): boolean =>
  settle.by === 'answer'
    ? settle.confirms_decision_id === read.my_decision?.id
    : settle.seen_ruling_id === (read.ruling_id ?? null);

export function recordMode(
  read: ScreeningAssignmentRead,
  config: ScreeningConfigRead,
  fullText?: {hasPdf: boolean},
  settle?: ScreeningAiSettle | null,
): RecordMode {
  const door = settle && isDoorOf(settle, read) ? settle : null;
  const answerOf = (decision: ScreeningRecordRow['outcome'] | undefined) =>
    fullText ? (decision ?? undefined) : asAnswer(decision);
  const mine = answerOf(read.my_decision?.decision);
  if (read.can_change && mine) {
    if (!fullText) {
      return {is: 'change', keep: mine, ...(door?.by === 'answer' && {confirms: door.confirms_decision_id})};
    }
    const offered = atFullText(fullText.hasPdf, mine);
    return {is: 'change', keep: mine, offered, ...withReason(mine, read.my_decision?.exclusion_reason)};
  }
  const rules = door?.by === 'ruling';
  if (read.can_resolve || rules) {
    const keep = answerOf(read.outcome?.decision);
    const on = {
      ruledOn: [read.my_decision, ...read.peer_decisions].flatMap((decision) => (decision ? [decision.id] : [])),
      seen: read.ruling_id,
      ...(rules && {door: true}),
    };
    let offered: readonly Answer[] = ['exclude', 'include'];
    // A colleague may have had the file, or not: all three, with a PDF or without.
    if (fullText) offered = ['exclude', 'not_retrieved', 'include'];
    // Without a full-text step a Maybe settles nothing, and the server refuses it.
    else if (hasFullTextStep(config)) offered = TITLE_ANSWERS;
    return {is: 'settle', keep, offered, on, ...(fullText && withReason(keep, read.outcome?.exclusion_reason))};
  }
  const isOverAi = read.outcome?.kind === 'ai' && read.can_answer;
  if ((read.status === 'awaiting_me' || isOverAi) && config.can_review) {
    return fullText ? {is: 'answer', offered: atFullText(fullText.hasPdf)} : {is: 'answer'};
  }
  const why = fullText ? whyClosedAtFullText : whyClosed;
  return {is: 'read_only', sentence: why(read, config)};
}

const DECIDED = {include: 'included', exclude: 'excluded', maybe: 'maybe', not_retrieved: 'not_retrieved'} as const;

/** The status the records list gives this record. */
export function recordStatus({status, outcome, my_decision}: ScreeningAssignmentRead): ScreeningRecordRow['status'] {
  if (status === 'decided' && outcome) return DECIDED[outcome.decision];
  if (status === 'awaiting_me') return 'to_screen';
  if (status === 'conflict') return 'conflict';
  return my_decision ? 'waiting' : 'in_review';
}
