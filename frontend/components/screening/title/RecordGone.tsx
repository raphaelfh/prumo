/**
 * An address named a record that is not in the list, or that the person may not open: the page went
 * back, and says so once. The history entry holds it, so the next step takes it away. Where an answer
 * was refused because the record left, that is what it says.
 */
import {useLocation} from 'react-router';

import {t} from '@/lib/copy';

/** `why`: the refusal, already announced. */
export interface RecordGone {
  recordGone: true;
  why?: string;
}
export const RECORD_GONE: RecordGone = {recordGone: true};

export function useRecordGone(): RecordGone | null {
  const state = useLocation().state as Partial<RecordGone> | null;
  return state?.recordGone ? (state as RecordGone) : null;
}

export const goneText = ({why}: RecordGone): string => why ?? t('screeningRead', 'recordGone');

/** The sentence, over the home or a list. `Announcer` reads it out. */
export function RecordGoneLine({className}: {className?: string}) {
  const gone = useRecordGone();
  return gone && <p className={className}>{goneText(gone)}</p>;
}
