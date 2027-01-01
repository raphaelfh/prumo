/**
 * Settling: the answers given to one record, in the line of the answer bar, and with its text their
 * whole reasons and what was written with them. Names show, and each comes as the server sends it: who
 * may see a colleague's answer, and when, is the server's rule.
 */
import {useId} from 'react';

import {t} from '@/lib/copy';
import {answerWithReason} from '@/lib/screening/errors';
import type {GivenReason} from '@/lib/screening/reasons';
import {cn} from '@/lib/utils';
import type {ScreeningAssignmentRead, ScreeningDecisionCreate} from '@/services/screeningService';

import {decisionLabel} from '../ScreeningParts';
import {AnswerMark} from './AnswerMark';

interface GivenBy {
  mine: boolean;
  reviewer_name: string | null;
  decision: ScreeningDecisionCreate['decision'];
  /** Of an Exclude at full text. An old API gives none. */
  exclusion_reason?: string | null;
}

const nameOf = ({mine, reviewer_name}: GivenBy) =>
  mine ? t('screeningLists', 'you') : (reviewer_name ?? t('screeningLists', 'unnamed'));

/** The same Exclude for different reasons. An answer without its reason (an old API) says nothing of it. */
function reasonsDiffer(answers: GivenBy[]): boolean {
  const reasons = new Set(answers.map((answer) => answer.exclusion_reason || null));
  return answers.every(({decision}) => decision === 'exclude') && reasons.size > 1 && !reasons.has(null);
}

/** "You and Ana differ", or that they chose different reasons for the same Exclude. */
export function whyDiffer(answers: GivenBy[]): string {
  const isReason = reasonsDiffer(answers);
  const unnamed = t('screeningLists', 'unnamed');
  const others = answers.filter((answer) => !answer.mine).map(nameOf);
  if (others.length < answers.length) {
    return t('screeningLists', isReason ? 'whyYourReasons' : 'whyYouDiffer').replace('{{name}}', () => others[0] ?? unnamed);
  }
  const [first = unnamed, second = unnamed] = others;
  return t('screeningLists', isReason ? 'whyTheirReasons' : 'whyTheyDiffer')
    .replace('{{first}}', () => first.charAt(0).toUpperCase() + first.slice(1))
    .replace('{{second}}', () => second);
}

/** In a list each answer has two lines for its name and reason. */
export function AnswersListed({answers}: {answers: GivenBy[]}) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {answers.map((answer, index) => (
        <span key={index} className="flex min-w-0 items-start gap-1 text-foreground">
          <span className="flex h-[1lh] shrink-0 items-center">
            <AnswerMark answer={answer.decision} />
          </span>
          <span className="line-clamp-2 min-w-0 wrap-anywhere">
            {nameOf(answer)}: {answerWithReason(answer.decision, answer.exclusion_reason ?? null)}
          </span>
        </span>
      ))}
    </span>
  );
}

/** "You: Exclude, Wrong dose", "Ana: Include". A long name or reason is cut, an answer never. */
function AnswersGiven({answers, className}: {answers: GivenBy[]; className?: string}) {
  return (
    <span className={cn('flex min-w-0 flex-wrap gap-x-3 gap-y-0.5', className)}>
      {answers.map((answer, index) => (
        <span key={index} className="flex min-w-0 max-w-full items-center gap-1 text-foreground">
          <AnswerMark answer={answer.decision} />
          <span className="flex min-w-0">
            <span className={answer.mine ? 'shrink-0' : 'truncate'}>{nameOf(answer)}</span>
            <span className="shrink-0 whitespace-pre">
              : {decisionLabel(answer.decision)}
              {answer.exclusion_reason && ', '}
            </span>
            {/* The reason is cut before the name. */}
            {answer.exclusion_reason && <span className="min-w-16 shrink-[99] truncate">{answer.exclusion_reason}</span>}
          </span>
        </span>
      ))}
    </span>
  );
}

/** "Settled as Exclude by Ana", with the reason of full text, which is cut first. */
export function SettledAs({outcome}: {outcome: NonNullable<ScreeningAssignmentRead['outcome']>}) {
  const {decision, exclusion_reason: reason, settled_by_me: isMine, settled_by_name: name} = outcome;
  const words = isMine ? 'settledAsByYou' : name ? 'settledAsBy' : 'settledAs';
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1 leading-5 text-foreground">
      <AnswerMark answer={decision} />
      <span className="truncate font-medium">
        {t('screeningRead', words)
          .replace('{{answer}}', decisionLabel(decision))
          .replace('{{name}}', () => name ?? '')}
      </span>
      {reason && (
        <>
          {' '}
          <span className="min-w-16 shrink-[99] truncate">
            {t('screeningRead', 'settledReason').replace('{{reason}}', () => reason)}
          </span>
        </>
      )}
    </span>
  );
}

/** My answer first, then the others in the server's order. */
const answersOf = ({my_decision: mine, peer_decisions: peers}: ScreeningAssignmentRead) => [
  ...(mine ? [{...mine, mine: true, reviewer_name: null}] : []),
  ...peers.map((peer) => ({...peer, mine: false})),
];

/** What the person settles on: both answers, and over them what it is settled as now, if it is. */
export function SettleAnswers({read}: {read: ScreeningAssignmentRead}) {
  const {outcome} = read;
  const answers = answersOf(read);
  if (outcome?.kind !== 'arbitrated') return <AnswersGiven answers={answers} className="gap-y-0 leading-5" />;
  return (
    <span className="flex min-w-0 max-w-full flex-col @[50rem]/answerbar:items-end">
      <SettledAs outcome={outcome} />
      {/* One line: the bar holds two. Reasons are with the text, and here only where they are the difference. */}
      <AnswersGiven
        answers={reasonsDiffer(answers) ? answers : answers.map((answer) => ({...answer, exclusion_reason: null}))}
        className="max-w-full flex-nowrap gap-y-0 leading-5"
      />
    </span>
  );
}

/** The sentence of a record whose answers differ in their reason alone; else null. */
export function whyReasonsDiffer(read: ScreeningAssignmentRead): string | null {
  const answers = answersOf(read);
  return reasonsDiffer(answers) ? whyDiffer(answers) : null;
}

/** The reasons in use on a record, for the question to mark: by whom, and the one that stands (`current`). */
export function reasonsInUse(read: ScreeningAssignmentRead, current: string | undefined, isSettling: boolean): GivenReason[] {
  const given = isSettling ? answersOf(read) : [];
  return [
    ...given.flatMap((answer) => (answer.exclusion_reason ? [{reason: answer.exclusion_reason, by: nameOf(answer)}] : [])),
    ...(current ? [{reason: current, by: t('screeningRead', 'currentReason')}] : []),
  ];
}

export function SettleNotes({read}: {read: ScreeningAssignmentRead}) {
  return (
    <>
      {read.copies_differ && <p className="text-sm">{t('screening', 'copiesDiffer')}</p>}
      <NotesGiven read={read} />
    </>
  );
}

export function NotesGiven({read}: {read: ScreeningAssignmentRead}) {
  const notes = answersOf(read).flatMap((answer) => (answer.rationale ? [{by: nameOf(answer), text: answer.rationale}] : []));
  return <Written title={t('screeningRead', 'notes')} rows={notes} />;
}

/** Every reason on the record in full, for the places that cut it. */
export function ReasonsGiven({read}: {read: ScreeningAssignmentRead}) {
  const {outcome} = read;
  const rows = answersOf(read).flatMap((answer) =>
    answer.exclusion_reason ? [{by: nameOf(answer), text: answer.exclusion_reason}] : [],
  );
  if (outcome?.exclusion_reason && (outcome.kind === 'arbitrated' || rows.length === 0)) {
    const by = outcome.kind === 'arbitrated' ? t('screening', 'statusArbitrated') : t('screeningLists', 'columnOutcome');
    rows.push({by, text: outcome.exclusion_reason});
  }
  return <Written title={t('screeningRead', 'reasons')} rows={rows} />;
}

function Written({title, rows}: {title: string; rows: {by: string; text: string}[]}) {
  const headingId = useId();
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2 border-t border-border/40 pt-4 text-sm">
      <h3 id={headingId} className="font-semibold">
        {title}
      </h3>
      <dl className="flex flex-col gap-2">
        {rows.map(({by, text}, index) => (
          <div key={index}>
            <dt className="text-muted-foreground">{by}</dt>
            <dd className="whitespace-pre-line">{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
