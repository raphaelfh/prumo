/**
 * Criteria at full text, which is also the question for the main reason of an Exclude. The reasons
 * are numbered from the start; `asked` makes the rows buttons and takes the key terms away. No number
 * changes.
 * The place it stands in has the one heading over it, and puts `QuestionHeading` there while it is
 * asked. It only draws: `useAnswerKeys` holds the question and its digits.
 */
import {useLayoutEffect, useRef} from 'react';

import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {NOT_MET, reasonGroups, type GivenReason, type ReasonGroup} from '@/lib/screening/reasons';
import type {CriterionSide, TermsInRecord} from '@/lib/screening/termMarks';
import {cn} from '@/lib/utils';

import {AlsoUnderlined, FoundTerms} from '../terms/FoundTerms';
import type {ScreeningCriteria} from '../title/CriteriaView';
import {CRITERION_BUTTON, CRITERION_ROW} from '../title/criterionRow';

export interface ReasonQuestionProps {
  criteria: ScreeningCriteria;
  /** The reasons of the open record's own read, in the server's order. */
  reasons: readonly string[];
  /** Look again and settling: the reasons in use, marked, also when they left the protocol. */
  given?: readonly GivenReason[];
  asked: boolean;
  /** The id of its `QuestionHeading`, which names the group while it is asked. */
  headingId: string;
  onPick: (reason: string) => void;
  /** The key terms in title and abstract, listed under their criterion while nothing is asked. */
  found?: TermsInRecord | null;
}

const NONE: readonly GivenReason[] = [];
/** The groups that hold criteria of the protocol. */
const SIDES: Partial<Record<ReasonGroup['under'], CriterionSide>> = {include: 'include', exclude: 'exclude'};

/** `Other` closes the list without a heading. */
function headingOf(under: ReasonGroup['under']): string | null {
  if (under === 'include') return t('screening', 'criteriaInclusion');
  if (under === 'exclude') return t('screening', 'criteriaExclusion');
  if (under === 'usual') return t('screeningRead', 'reasonsUsual');
  return under === 'gone' ? t('screeningRead', 'reasonsGone') : null;
}

/** The question, in the place of the heading "Criteria". It takes the focus, so that a second Enter picks nothing. */
export function QuestionHeading({id, criteria}: {id: string; criteria: ScreeningCriteria}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => ref.current?.focus({preventScroll: true}), []);
  return (
    <h2 id={id} ref={ref} tabIndex={-1} className="min-w-0 pl-2 text-sm font-semibold text-foreground outline-hidden">
      {t('screeningRead', criteria.exclusion.length > 0 ? 'askCriterion' : 'askReason')}
    </h2>
  );
}

export function ReasonQuestion({criteria, reasons, given = NONE, asked, headingId, onPick, found}: ReasonQuestionProps) {
  const termsOf = (under: ReasonGroup['under'], text: string) => {
    const side = SIDES[under];
    const terms = asked || !side ? undefined : found?.of(side, text)?.terms;
    return terms && terms.length > 0 && (
      <div className="pb-1.5 pl-9 pr-2 leading-5">
        <FoundTerms terms={terms} />
      </div>
    );
  };
  return (
    <div role={asked ? 'group' : undefined} aria-labelledby={asked ? headingId : undefined} className="flex flex-col gap-3 text-[13px]">
      {reasonGroups(criteria, reasons, given).map(({under, lines, rows}) => {
        const title = headingOf(under);
        return (
          <section key={under} className="flex flex-col gap-1">
            {title && <h3 className="px-2 font-semibold text-foreground">{title}</h3>}
            <ul className="flex flex-col gap-0.5 wrap-anywhere">
              {rows.map(({number, reason}) => {
                const by = given.filter((one) => one.reason === reason).map((one) => one.by);
                const isUnmet = under === 'include';
                const row = (
                  <>
                    <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{number}</span>{' '}
                    <span className={cn('min-w-0 flex-1', by.length > 0 && 'font-medium')}>
                      {/* The heading above says "Include if"; as a reason it is the opposite. */}
                      {isUnmet && asked && <span className="sr-only">{NOT_MET}</span>}{' '}
                      {isUnmet ? reason.slice(NOT_MET.length) : reason}
                      {by.length > 0 && (
                        <>
                          {' '}
                          <span className="block font-normal text-muted-foreground">{by.join(', ')}</span>
                        </>
                      )}
                    </span>
                  </>
                );
                return (
                  <li key={reason}>
                    {asked ? (
                      <button
                        type="button"
                        onKeyDown={refuseHeldEnter}
                        onClick={() => onPick(reason)}
                        className={cn(CRITERION_ROW, CRITERION_BUTTON)}
                      >
                        {row}
                      </button>
                    ) : (
                      <div className={CRITERION_ROW}>{row}</div>
                    )}{' '}
                    {termsOf(under, isUnmet ? reason.slice(NOT_MET.length) : reason)}
                  </li>
                );
              })}
              {lines.map((line) => (
                // Under the text of the numbered rows.
                <li key={line}>
                  <p className="py-1.5 pl-9 pr-2 leading-5 text-foreground">{line}</p>
                  {termsOf(under, line)}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {!asked && found && <AlsoUnderlined terms={found.others} />}
    </div>
  );
}
