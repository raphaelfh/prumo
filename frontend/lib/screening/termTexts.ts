/** What the screen says of a criterion's key terms, in the row and in the line above the bar. It never says that a criterion is met. */
import {t} from '@/lib/copy';

import type {CriterionTerms} from './termMarks';

/** Null while the terms are on their way. */
export function placesText(found: CriterionTerms | null, isUnread: boolean): string | null {
  if (!found) return isUnread ? t('keyTerms', 'notRead') : null;
  if (found.places === 0) return t('keyTerms', 'noPlace');
  return found.places === 1 ? t('keyTerms', 'onePlace') : t('keyTerms', 'places').replace('{{n}}', String(found.places));
}

export function criterionText(number: number, found: CriterionTerms | null, isUnread: boolean): string | null {
  const places = placesText(found, isUnread);
  if (!found || !places) return places;
  return t('keyTerms', found.places === 0 ? 'criterionNone' : 'criterionPlaces')
    .replace('{{n}}', String(number))
    .replace('{{places}}', places);
}
