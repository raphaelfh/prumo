/**
 * What a screening failure says, and what the answer queue does about it. A mapped
 * `ApiError.code` wins; else the status decides. A mapped key never carries a `{{…}}`
 * placeholder: `screeningErrorMessage` fills nothing, so one would reach the user literally.
 */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {screening} from '@/lib/copy/screening';

type ScreeningCopyKey = keyof typeof screening;

/**
 * What happens to an answer that met a failure:
 * - `go_on`: this record takes no answer any more; it is said once and the queue goes on;
 * - `stay`: the record comes back with its answer, not saved;
 * - `look_again`: the same, after the record is read again, because what the answer was given on changed;
 * - `send_again`: it may not have arrived: Retry;
 * - `wait`: too many requests, so it is sent again by itself;
 * - `needs_setup`: a manager confirms the start first, then Retry stores it.
 */
export type AnswerFailure = 'go_on' | 'stay' | 'look_again' | 'send_again' | 'wait' | 'needs_setup';

/** Not a server code: a Retry found that a colleague had recorded the same agreed answer. */
export const SETTLED_BY_COLLEAGUE = 'SETTLED_BY_COLLEAGUE';
/** Nor this one: a colleague settled it another way since the person read the record. */
export const SETTLED_DIFFERENTLY = 'SETTLED_DIFFERENTLY';
/** Nor this one: the AI suggestion changed, and the record takes no answer any more. Why is not known. */
export const RECORD_CHANGED = 'RECORD_CHANGED';

/** Nor this one: a 404 at full text. The record is still there, but its title/abstract answer changed or the step is off. */
export const LEFT_FULL_TEXT = 'LEFT_FULL_TEXT';

// Every screening 422 (config, decision, arbitration, import) shares
// `errorValidation`: generic on purpose.
const CODES: Record<string, readonly [ScreeningCopyKey, AnswerFailure]> = {
  SCREENING_CONFIG_FROZEN: ['errorConfigFrozen', 'stay'],
  SCREENING_TOO_FEW_REVIEWERS: ['errorTooFewReviewers', 'stay'],
  SCREENING_POLICY_CHANGED: ['errPolicyChanged', 'stay'],
  SCREENING_CONFIRM_NEEDED: ['errConfirmNeeded', 'needs_setup'],
  VALIDATION_ERROR: ['errorValidation', 'stay'],
  NCBI_EMAIL_NOT_CONFIGURED: ['errNcbiEmailMissing', 'stay'],
  SERVICE_UNAVAILABLE: ['errQueueUnavailable', 'send_again'],
  SCREENING_REVIEWER_CAP: ['errReviewerCap', 'go_on'],
  SETTLED_BY_COLLEAGUE: ['errSettledByColleague', 'go_on'],
  RECORD_CHANGED: ['errRecordChanged', 'go_on'],
  LEFT_FULL_TEXT: ['errLeftFullText', 'go_on'],
  SCREENING_UNKNOWN_EXCLUSION_REASON: ['errReasonsChanged', 'look_again'],
  SCREENING_NOT_CONFIGURED: ['errNotConfigured', 'stay'],
  SCREENING_STALE_DECISIONS: ['errStaleDecisions', 'look_again'],
  SCREENING_NOT_IN_CONFLICT: ['errNotInConflict', 'go_on'],
  SCREENING_DECISION_FINAL: ['errDecisionFinal', 'go_on'],
  SCREENING_PHASE_ADVANCED: ['errPhaseAdvanced', 'go_on'],
  SCREENING_NOT_LAST_ANSWER: ['errNotLastAnswer', 'go_on'],
  SCREENING_UNDO_CLOSED: ['errUndoClosed', 'go_on'],
  SCREENING_DECISION_NOT_IN_PHASE: ['errDecisionNotInPhase', 'stay'],
  SCREENING_REASON_REQUIRED: ['errReasonRequired', 'stay'],
  SCREENING_AI_SUGGESTION_STALE: ['errAiSuggestionStale', 'look_again'],
  SCREENING_AI_RUN_ACTIVE: ['errAiRunActive', 'stay'],
  SCREENING_AI_NO_PROTOCOL: ['errAiNoProtocol', 'stay'],
  SCREENING_AI_NOTHING_TO_RUN: ['errAiNothingToRun', 'stay'],
  SCREENING_AI_NO_ACTIVE_RUN: ['errAiNoActiveRun', 'stay'],
  SCREENING_AI_VISIBLE_LOCKED: ['errAiVisibleLocked', 'stay'],
  MISSING_API_KEY: ['errAiMissingKey', 'stay'],
};

export function screeningErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const known = CODES[error.code];
    if (known) return t('screening', known[0]);
    if (error.status === 403) return t('screening', 'errorForbidden');
    if (error.status === 404) return t('screening', 'errorNotFound');
  }
  return t('screening', 'errorGeneric');
}

/** An unknown refusal stays: an answer is never dropped for a reason nobody has read. */
export function answerFailure(error: unknown): AnswerFailure {
  if (!(error instanceof ApiError)) return 'stay';
  const known = CODES[error.code];
  if (known) return known[1];
  if (error.status === 429) return 'wait';
  if (error.status === 404) return 'go_on';
  return error.status === 0 || error.status === 408 || error.status >= 500 ? 'send_again' : 'stay';
}

const ANSWERS = {
  include: 'decisionInclude',
  exclude: 'decisionExclude',
  maybe: 'decisionMaybe',
  not_retrieved: 'decisionNotRetrieved',
} as const;

export const answerWord = (decision: keyof typeof ANSWERS): string => t('screening', ANSWERS[decision]);

/** "Exclude, Wrong outcome"; the word alone without a reason. */
export function answerWithReason(decision: keyof typeof ANSWERS, reason: string | null): string {
  if (!reason) return answerWord(decision);
  return t('screeningRead', 'answerWithReason')
    .replace('{{answer}}', answerWord(decision))
    .replace('{{reason}}', () => reason);
}

const COUNT = new Intl.NumberFormat('en-US');

/**
 * The wording of an answer that was not taken. A start that a manager must confirm
 * names the articles it is about; `errConfirmNeeded` belongs to the Save in Who decides.
 */
export function answerErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'SCREENING_CONFIRM_NEEDED') {
    const affected = Number(error.details?.affected);
    if (affected === 1) return t('screening', 'errConfirmStartOne');
    if (!(affected > 1)) return t('screening', 'errConfirmStart');
    return t('screening', 'errConfirmStartMany').replace('{{n}}', COUNT.format(affected));
  }
  if (error instanceof ApiError && error.code === SETTLED_BY_COLLEAGUE && error.details?.note) {
    return t('screening', 'errSettledByColleagueNote');
  }
  if (error instanceof ApiError && error.code === SETTLED_DIFFERENTLY) {
    const {decision, reason} = error.details as {decision: keyof typeof ANSWERS; reason: string | null};
    return t('screening', reason ? 'errSettledDifferentlyReason' : 'errSettledDifferently').replace('{{answer}}', () =>
      answerWithReason(decision, reason),
    );
  }
  return screeningErrorMessage(error);
}

/**
 * The wording of a refused AI pre-screen start or cancel: the cap names its count and limit from
 * `details`, and an unavailable queue is the pre-screen's, not the import's; the rest is the
 * screening wording.
 */
export function aiRunErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'SCREENING_AI_RUN_TOO_LARGE') {
      const count = Number(error.details?.count);
      const limit = Number(error.details?.limit);
      if (Number.isFinite(count) && Number.isFinite(limit)) {
        return t('screeningAi', 'errAiRunTooLarge')
          .replace('{{n}}', COUNT.format(count))
          .replace('{{limit}}', COUNT.format(limit));
      }
    }
    if (error.code === 'SERVICE_UNAVAILABLE') return t('screeningAi', 'errAiQueueUnavailable');
  }
  return screeningErrorMessage(error);
}
