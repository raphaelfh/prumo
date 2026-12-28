/** What a person should know before the query on offer is run again: said above it in the box. */
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {sameQuery} from '@/lib/protocol/searchState';
import {fill} from '@/lib/reporting/fill';
import type {QueryOnOffer} from '@/lib/search/queryOnOffer';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import type {SearchRow} from '@/services/searchService';

const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Where the working strategy is, and who saves it to the protocol: nobody is named while that is not known (`null`). */
export function notInProtocolYet(canSave: boolean | null): string {
  if (canSave === null) return t('search', 'workingNotThere');
  return t('search', canSave ? 'workingSaveIt' : 'workingNotSaved');
}

/**
 * `document` is the strategy the offer was written from; `today` is `YYYY-MM-DD`; `unsaved`: the strategy
 * in Search has edits the server does not hold, so they are not in an offer of it; `canSave`: the person
 * may save it to the protocol, `null` while that is not known.
 */
export function updateNotes(
  offer: QueryOnOffer,
  document: StrategyDocument | null,
  last: SearchRow,
  today: string,
  {unsaved, canSave}: {unsaved: boolean; canSave: boolean | null},
): string[] {
  const notes: string[] = [];
  if (offer.from === 'working') notes.push(notInProtocolYet(canSave));
  if (offer.from === 'working' && unsaved) notes.push(t('search', 'workingUnsaved'));
  // A query that was not kept cannot be compared.
  if (last.query_text && !sameQuery(offer.query, last.query_text)) notes.push(t('search', 'updateDiffers'));
  // The limits of a text strategy are inside its query.
  const end = document?.mode === 'blocks' ? document.limits?.dates?.to_date : null;
  if (end && FULL_DATE.test(end) && end < today) {
    notes.push(fill(t('search', 'updateEnds'), {date: formatCalendarDate(end)}));
  }
  return notes;
}
