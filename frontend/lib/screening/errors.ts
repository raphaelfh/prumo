/**
 * The one wording of a screening failure. A mapped `ApiError.code` wins; else
 * the status decides. A mapped key never carries a `{{…}}` placeholder: this
 * function fills nothing, so a placeholder would reach the user literally.
 */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {screening} from '@/lib/copy/screening';

type ScreeningCopyKey = keyof typeof screening;

// Every screening 422 (config, decision, arbitration, import) shares
// `errorValidation`: generic on purpose.
const CODE_TO_KEY: Record<string, ScreeningCopyKey> = {
  SCREENING_CONFIG_FROZEN: 'errorConfigFrozen',
  SCREENING_TOO_FEW_REVIEWERS: 'errorTooFewReviewers',
  SCREENING_POLICY_CHANGED: 'errPolicyChanged',
  SCREENING_CONFIRM_NEEDED: 'errConfirmNeeded',
  VALIDATION_ERROR: 'errorValidation',
  NCBI_EMAIL_NOT_CONFIGURED: 'errNcbiEmailMissing',
  SERVICE_UNAVAILABLE: 'errQueueUnavailable',
  SCREENING_REVIEWER_CAP: 'errReviewerCap',
  SCREENING_UNKNOWN_EXCLUSION_REASON: 'errReasonsChanged',
  SCREENING_NOT_CONFIGURED: 'errNotConfigured',
  SCREENING_STALE_DECISIONS: 'errStaleDecisions',
  SCREENING_NOT_IN_CONFLICT: 'errNotInConflict',
  SCREENING_DECISION_FINAL: 'errDecisionFinal',
  SCREENING_PHASE_ADVANCED: 'errPhaseAdvanced',
  SCREENING_NOT_LAST_ANSWER: 'errNotLastAnswer',
  SCREENING_UNDO_CLOSED: 'errUndoClosed',
  SCREENING_DECISION_NOT_IN_PHASE: 'errDecisionNotInPhase',
  SCREENING_REASON_REQUIRED: 'errReasonRequired',
  SCREENING_AI_SUGGESTION_STALE: 'errAiSuggestionStale',
  SCREENING_AI_RUN_ACTIVE: 'errAiRunActive',
  SCREENING_AI_NO_PROTOCOL: 'errAiNoProtocol',
  SCREENING_AI_NOTHING_TO_RUN: 'errAiNothingToRun',
  SCREENING_AI_NO_ACTIVE_RUN: 'errAiNoActiveRun',
  SCREENING_AI_VISIBLE_LOCKED: 'errAiVisibleLocked',
  MISSING_API_KEY: 'errAiMissingKey',
};

export function screeningErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const key = CODE_TO_KEY[error.code];
    if (key) return t('screening', key);
    if (error.status === 403) return t('screening', 'errorForbidden');
    if (error.status === 404) return t('screening', 'errorNotFound');
  }
  return t('screening', 'errorGeneric');
}

const COUNT = new Intl.NumberFormat('en-US');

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
