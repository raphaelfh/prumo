/**
 * What the reading screen offers on a record that was opened by its address, from the server's read
 * of it. `can_change` wins over `can_resolve`: my own answer is given again as an answer, so that it
 * can still be undone and changed later. The sentence of a record that takes nothing uses only what
 * the caller already sees: it is the same whether or not a colleague has answered.
 */
import type {Answer} from '@/components/screening/title/AnswerMark';
import {t} from '@/lib/copy';
import type {RuledOn} from '@/lib/screening/answerQueue';
import {whoDecides} from '@/lib/screening/home';
import type {ScreeningAssignmentRead, ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

export type RecordMode =
  | {is: 'answer'}
  /** `keep`: the answer that stands. */
  | {is: 'change'; keep: Answer}
  /** A ruling `on` the decisions shown, and on what was agreed before, which is `keep`. */
  | {is: 'settle'; keep: Answer | undefined; offered: readonly Answer[]; on: RuledOn}
  /** `sentence`: why my answer cannot change; null where I gave none. */
  | {is: 'read_only'; sentence: string | null};

/** Not retrieved belongs to full text. */
const asAnswer = (decision: ScreeningRecordRow['outcome'] | undefined): Answer | undefined =>
  decision && decision !== 'not_retrieved' ? decision : undefined;

function whyClosed(read: ScreeningAssignmentRead, config: ScreeningConfigRead): string | null {
  if (!read.my_decision) return null;
  const decides = whoDecides(config).title_abstract;
  if (config.can_review && decides === 'two_people') return t('screeningRead', 'closedTwoPeople');
  const kind = read.outcome?.kind;
  if (config.can_review && decides === 'one_person' && (kind === 'solo' || kind === 'arbitrated')) {
    return t('screeningRead', 'closedFullText');
  }
  return t('screeningRead', 'closedAnswer');
}

export function recordMode(read: ScreeningAssignmentRead, config: ScreeningConfigRead): RecordMode {
  const mine = asAnswer(read.my_decision?.decision);
  if (read.can_change && mine) return {is: 'change', keep: mine};
  if (read.can_resolve) {
    const hasFullText = config.full_text_reviewer_count !== null;
    return {
      is: 'settle',
      keep: asAnswer(read.outcome?.decision),
      // Without a full-text step a Maybe settles nothing, and the server refuses it.
      offered: hasFullText ? ['exclude', 'maybe', 'include'] : ['exclude', 'include'],
      on: {
        ruledOn: [read.my_decision, ...read.peer_decisions].flatMap((decision) => (decision ? [decision.id] : [])),
        seen: read.ruling_id,
      },
    };
  }
  if (read.status === 'awaiting_me' && config.can_review) return {is: 'answer'};
  return {is: 'read_only', sentence: whyClosed(read, config)};
}

const DECIDED = {include: 'included', exclude: 'excluded', maybe: 'maybe', not_retrieved: 'not_retrieved'} as const;

/** The status the records list gives this record. */
export function recordStatus({status, outcome, my_decision}: ScreeningAssignmentRead): ScreeningRecordRow['status'] {
  if (status === 'decided' && outcome) return DECIDED[outcome.decision];
  if (status === 'awaiting_me') return 'to_screen';
  if (status === 'conflict') return 'conflict';
  return my_decision ? 'waiting' : 'in_review';
}
