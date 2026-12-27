/**
 * An address named a record that is not in the list, or that the person may not open: the page went
 * back, and says so once. The history entry holds it, so the next step takes it away.
 */
import {useLocation} from 'react-router';

import {t} from '@/lib/copy';

export const RECORD_GONE = {recordGone: true};

export const useRecordGone = (): boolean =>
  (useLocation().state as Partial<typeof RECORD_GONE> | null)?.recordGone === true;

/** The sentence, over the home or a list. `Announcer` reads it out. */
export function RecordGoneLine({className}: {className?: string}) {
  return useRecordGone() && <p className={className}>{t('screeningRead', 'recordGone')}</p>;
}
