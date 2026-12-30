/**
 * An article's screening stage for the Articles list chip: one label, an
 * optional phase prefix, and a tone. Pure over the phase-less records read
 * (`ScreeningRecordRow`, one row per article) and the project's full-text
 * switch. The prefix says which phase an open or provisional status belongs
 * to; a terminal status (excluded, full-text included) stands alone, and so does what the AI decided alone.
 */
import {
  aiDecidedLabel,
  QUEUE_FLAG_TONE,
  queueFlagLabel,
  RECORD_STATUS_LABEL,
  RECORD_STATUS_TONE,
} from '@/components/screening/RecordStatusChip';
import type {screening} from '@/lib/copy/screening';
import type {ScreeningRecordRow} from '@/services/screeningService';

type ScreeningCopyKey = keyof typeof screening;

export type ArticleStage = {
  label: ScreeningCopyKey;
  prefix: 'tabTitleAbstract' | 'tabFullText' | null;
  tone: string;
};

export function articleScreeningStage(
  row: ScreeningRecordRow | undefined,
  opts: {fullTextOn: boolean; isDuplicate: boolean},
): ArticleStage | null {
  if (opts.isDuplicate) {
    return {label: 'stageDuplicate', prefix: null, tone: RECORD_STATUS_TONE.not_retrieved};
  }
  if (!row) return null;

  const {status, phase} = row;
  // The AI's decision never has the word or the colour of a person's.
  if (row.outcome_kind === 'ai' && row.outcome) {
    return {label: aiDecidedLabel(row.outcome), prefix: null, tone: RECORD_STATUS_TONE.not_retrieved};
  }
  const flag = queueFlagLabel(status, row.held_as_duplicate, row.selected_elsewhere);
  if (flag) return {label: flag, prefix: null, tone: QUEUE_FLAG_TONE};

  const label = RECORD_STATUS_LABEL[status];
  const tone = RECORD_STATUS_TONE[status];
  const prefixOf = phase === 'full_text' ? 'tabFullText' : 'tabTitleAbstract';

  if (status === 'excluded') return {label, prefix: null, tone};
  if (status === 'included') {
    // A full-text inclusion is final; a title/abstract one only passes the article on while full text is on.
    return {label, prefix: phase === 'title_abstract' && opts.fullTextOn ? 'tabTitleAbstract' : null, tone};
  }
  return {label, prefix: prefixOf, tone};
}
