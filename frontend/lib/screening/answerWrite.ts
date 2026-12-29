/** One write of the answer queue: what is sent, and what a read of its record says about it. */
import {ApiError} from '@/integrations/api/client';
import {SETTLED_BY_COLLEAGUE, SETTLED_DIFFERENTLY} from '@/lib/screening/errors';
import type {RecordRef} from '@/lib/screening/queueList';
import type {ScreeningArbitrationCreate, ScreeningAssignmentRead, ScreeningDecisionCreate} from '@/services/screeningService';

export interface GivenAnswer {
  decision: ScreeningDecisionCreate['decision'];
  /** Of an Exclude at full text: the server's own text. */
  exclusionReason?: string | null;
  /** As it stood on screen; one edited after a failure is read from `notes` by Retry. */
  note?: string;
}

export interface Sent {
  record: RecordRef;
  /** Read the record first: an earlier try may have arrived. */
  check: boolean;
  /** The record stays open until the answer is stored. */
  stays: boolean;
  keeps: boolean;
  /** The note typed for this record when it was given: Retry sends a later one. */
  draft: string | undefined;
  /** The decision the server stored. */
  decisionId: string | null;
  done(stored: boolean): void;
}
export type DecisionWrite = Sent & {
  kind: 'answer' | 'change';
  body: ScreeningDecisionCreate;
  /** What was sent for this record without an answer: the server may hold one of them. */
  lost: ScreeningDecisionCreate[];
};
type RulingWrite = Sent & {
  kind: 'ruling';
  body: ScreeningArbitrationCreate & {decision: ScreeningDecisionCreate['decision']};
  /** An earlier try had another note. A read never shows a ruling's note, so this one is sent anyway. */
  renoted: boolean;
  /** To resolve from the AI opened it: the record itself does not say that it takes one. */
  door: boolean;
};
export type Write = DecisionWrite | RulingWrite;

/** The server does not normalise a note, so each try carries the very same one: none when blank. */
export function rationaleOf(note: string | undefined): {rationale?: string} {
  const rationale = note?.trim();
  return rationale ? {rationale} : {};
}

export function bodyOf({decision, exclusionReason, note}: GivenAnswer): ScreeningDecisionCreate {
  return {
    decision,
    ...(exclusionReason ? {exclusion_reason: exclusionReason} : {}),
    ...rationaleOf(note),
  };
}

type Answered = Pick<ScreeningDecisionCreate, 'decision' | 'exclusion_reason'>;

/** The same answer, with the same main reason or none. */
const isSame = (one: Answered, other: Answered) =>
  one.decision === other.decision && (one.exclusion_reason ?? null) === (other.exclusion_reason ?? null);

/** The ruling that stands has the outcome of this one. A reason counts only where this one gives it: title/abstract does not. */
const settlesAs = (outcome: Answered, body: Answered) =>
  body.exclusion_reason ? isSame(outcome, body) : outcome.decision === body.decision;

export function isStored(body: ScreeningDecisionCreate, {my_decision: mine}: ScreeningAssignmentRead): boolean {
  if (mine === null || !isSame(mine, body) || mine.rationale !== (body.rationale ?? null)) return false;
  // The answer that is kept is the same: a new one has another id.
  return !body.confirms_decision_id || mine.id !== body.confirms_decision_id;
}

export function hasArrived(write: Write, read: ScreeningAssignmentRead): boolean {
  if (write.kind !== 'ruling') return isStored(write.body, read);
  const {seen_ruling_id: seen} = write.body;
  // Settled again the same way with a note: the ruling that stood says nothing about this one.
  if (!write.keeps && seen && read.ruling_id === seen) return false;
  // Any other with the same outcome is this one, or a colleague's.
  return read.outcome?.kind === 'arbitrated' && settlesAs(read.outcome, write.body);
}

/** What to say when a colleague has settled the record and this ruling was given without seeing it. */
export function settledByColleague(write: Write, {outcome, ruling_id}: ScreeningAssignmentRead): ApiError | null {
  if (write.kind !== 'ruling' || outcome?.kind !== 'arbitrated' || outcome.settled_by_me !== false) return null;
  if (ruling_id && ruling_id === write.body.seen_ruling_id) return null;
  return settlesAs(outcome, write.body)
    ? new ApiError(SETTLED_BY_COLLEAGUE, 'settled the same way', 409, undefined, {
        note: Boolean(write.body.rationale),
        ruling: ruling_id,
      })
    : new ApiError(SETTLED_DIFFERENTLY, 'settled differently', 409, undefined, {
        decision: outcome.decision,
        reason: outcome.exclusion_reason,
      });
}

export function canTake(write: Write, read: ScreeningAssignmentRead): boolean {
  if (write.kind === 'ruling') {
    return read.can_resolve || (write.door && (read.ruling_id ?? null) === (write.body.seen_ruling_id ?? null));
  }
  // Over a decision of the AI a first answer can be given, though the record has its outcome.
  return read.can_change || read.can_answer || read.status === 'awaiting_me';
}
