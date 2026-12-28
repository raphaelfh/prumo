/** What a run of suggested key terms says to the person. */
import {t} from '@/lib/copy';
import {RUN_FAILED} from '@/lib/search/suggestionMessages';
import type {TermSuggestionRun} from '@/services/termSuggestionsService';

const FAILED: Record<NonNullable<TermSuggestionRun['error_code']>, () => string> = {
  ...RUN_FAILED,
  ACCESS_LOST: () => t('keyTerms', 'accessLost'),
  NO_CRITERIA: () => t('keyTerms', 'noCriteria'),
  PROTOCOL_NOT_SHARED: () => t('keyTerms', 'notShared'),
};

/** What came of a run that has no term to show for it, or null. */
export function suggestionRunMessage({status, error_code: code}: TermSuggestionRun): string | null {
  if (status === 'nothing') return t('suggest', 'nothing');
  if (status !== 'failed') return null;
  // A code of a newer server has no words here.
  return (code && FAILED[code]?.()) || t('suggest', 'failed');
}
