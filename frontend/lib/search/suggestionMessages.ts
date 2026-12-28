/** What a run of suggested terms, or a refused start, says to the person. */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {isAnswerLost, isStrategyChanged} from '@/lib/search/searchErrors';
import type {SuggestionRun} from '@/services/suggestionService';

type Code = NonNullable<SuggestionRun['error_code']>;

/** Those of every run that suggests terms. */
export const RUN_FAILED = {
  MISSING_API_KEY: () => t('suggest', 'noKey'),
  ENGINE_RETIRED: () => t('protocolStart', 'draftEngineRetired'),
  LLM_ENDPOINT_UNAVAILABLE: () => t('protocolStart', 'draftConnectionUnavailable'),
  INVALID_OUTPUT: () => t('suggest', 'unreadable'),
  TIMEOUT: () => t('protocolStart', 'draftTimeout'),
  STOPPED: () => t('suggest', 'stopped'),
  SUGGEST_FAILED: () => t('suggest', 'failed'),
};

const FAILED: Record<Code, () => string> = {
  ...RUN_FAILED,
  ACCESS_LOST: () => t('suggest', 'accessLost'),
  CONCEPT_GONE: () => t('suggest', 'conceptGone'),
};

/** What came of a run that has no term to show for it, or `null`. */
export function runMessage(run: SuggestionRun): string | null {
  if (run.status === 'nothing') return t('suggest', 'nothing');
  if (run.status !== 'failed') return null;
  // A code of a newer server has no words here.
  return (run.error_code && FAILED[run.error_code]?.()) || t('suggest', 'failed');
}

/** Why a start was refused or went unanswered. */
export function startMessage(error: unknown): string {
  if (isStrategyChanged(error)) return t('suggest', 'changed');
  // Its request id is kept, so the same press again finds the run, if there is one.
  if (isAnswerLost(error)) return `${t('strategy', 'leftNoAnswer')} ${t('suggest', 'askAgain')}`;
  if (error instanceof ApiError) {
    // By status: a route's own limit answers without the envelope, so without a code. The
    // person's quota says how long to wait, up to an hour.
    if (error.status === 429) return error.details?.retry_after ? error.message : t('protocolStart', 'draftTooMany');
    // Trying again cannot help: why, in the server's own words.
    if ([403, 404].includes(error.status)) return error.message;
    if (error.code === 'ENGINE_CHANGED') return t('suggest', 'engineChanged');
    if (error.code === 'MISSING_API_KEY') return t('suggest', 'noKey');
    if (error.code === 'LLM_ENGINE_RETIRED') return t('protocolStart', 'draftEngineRetired');
    if (error.code === 'LLM_ENDPOINT_UNAVAILABLE') return t('protocolStart', 'draftConnectionUnavailable');
  }
  return t('suggest', 'notStarted');
}
