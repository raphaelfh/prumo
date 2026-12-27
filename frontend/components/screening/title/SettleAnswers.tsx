/**
 * Settling: the answers given to one record, in the line of the answer bar, and under its text what
 * was written with them. Names show, and each comes as the server sends it: who may see a
 * colleague's answer, and when, is the server's rule.
 */
import {useId} from 'react';

import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {ScreeningAssignmentRead, ScreeningDecisionCreate} from '@/services/screeningService';

import {decisionLabel} from '../ScreeningParts';
import {AnswerMark} from './AnswerMark';

interface GivenBy {
  mine: boolean;
  reviewer_name: string | null;
  decision: ScreeningDecisionCreate['decision'];
}

const nameOf = ({mine, reviewer_name}: GivenBy) =>
  mine ? t('screeningLists', 'you') : (reviewer_name ?? t('screeningLists', 'unnamed'));

/** "You: Exclude", "Ana: Include". A long name is cut, an answer never. */
export function AnswersGiven({answers, className}: {answers: GivenBy[]; className?: string}) {
  return (
    <span className={cn('flex min-w-0 flex-wrap gap-x-3 gap-y-0.5', className)}>
      {answers.map((answer, index) => (
        <span key={index} className="flex min-w-0 max-w-full items-center gap-1 text-foreground">
          {answer.decision !== 'not_retrieved' && <AnswerMark answer={answer.decision} />}
          <span className="flex min-w-0">
            <span className="truncate">{nameOf(answer)}</span>
            <span className="shrink-0 whitespace-pre">: {decisionLabel(answer.decision)}</span>
          </span>
        </span>
      ))}
    </span>
  );
}

/** My answer first, then the others in the server's order. */
const answersOf = ({my_decision: mine, peer_decisions: peers}: ScreeningAssignmentRead) => [
  ...(mine ? [{...mine, mine: true, reviewer_name: null}] : []),
  ...peers.map((peer) => ({...peer, mine: false})),
];

export function SettleAnswers({read}: {read: ScreeningAssignmentRead}) {
  return <AnswersGiven answers={answersOf(read)} className="gap-y-0 leading-5" />;
}

export function SettleNotes({read}: {read: ScreeningAssignmentRead}) {
  const headingId = useId();
  const notes = answersOf(read).filter((answer) => answer.rationale);
  return (
    <>
      {read.copies_differ && <p className="text-sm">{t('screening', 'copiesDiffer')}</p>}
      {notes.length > 0 && (
        <section aria-labelledby={headingId} className="flex flex-col gap-2 border-t border-border/40 pt-4 text-sm">
          <h3 id={headingId} className="font-semibold">
            {t('screeningRead', 'notes')}
          </h3>
          <dl className="flex flex-col gap-2">
            {notes.map((answer) => (
              <div key={answer.id}>
                <dt className="text-muted-foreground">{nameOf(answer)}</dt>
                <dd className="whitespace-pre-line">{answer.rationale}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}
