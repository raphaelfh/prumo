/**
 * The last record this person settled, with the way back to it: a new ruling corrects the old one, so there is no Undo.
 * Said only while it stands: a colleague may have settled the record again.
 */
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {hasFullTextStep} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';

import type {Answer} from './AnswerMark';
import {LastRecord} from './LastRecord';

interface LastSettledProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** The article that is open: of that one nothing is said. */
  openArticle?: string;
}

export function LastSettled({projectId, config, openArticle}: LastSettledProps) {
  const go = useScreeningGo();
  const title = useAnswerQueue(projectId, 'title_abstract').state.settled;
  const text = useAnswerQueue(projectId, 'full_text').state.settled;
  const isText = text !== null && (title === null || text.at > title.at);
  const phase = isText ? 'full_text' : 'title_abstract';
  const last = isText ? text : title;
  const records = useScreeningRecords(projectId, phase, phase === 'title_abstract' || hasFullTextStep(config));
  const row = last && records.data?.rows.find((one) => one.assignment_id === last.record.id);
  const stands =
    row?.outcome_kind === 'arbitrated' &&
    row.outcome === last?.decision &&
    row.outcome_exclusion_reason === last.exclusionReason;
  if (!last || !stands || last.record.articleId === openArticle) return null;
  return (
    <LastRecord
      wrap
      settled
      record={last.record.name}
      answer={last.decision as Answer}
      reason={isText ? last.exclusionReason : undefined}
      onLookAgain={() => go('second_look', {article: last.record.articleId, ...(isText && {phase})})}
    />
  );
}
