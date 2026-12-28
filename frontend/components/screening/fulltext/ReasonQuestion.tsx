/**
 * Criteria at full text, which is also the question for the main reason of an Exclude. The reasons
 * are numbered from the start; `asked` makes the rows buttons. Nothing moves and no number changes.
 * The place it stands in has the one heading over it, and puts `QuestionHeading` there while it is
 * asked. It only draws: `useAnswerKeys` holds the question and its digits.
 */
import {useLayoutEffect, useRef} from 'react';

import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {NOT_MET, reasonGroups, type GivenReason, type ReasonGroup} from '@/lib/screening/reasons';
import {cn} from '@/lib/utils';

import type {ScreeningCriteria} from '../title/CriteriaView';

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
}

const NONE: readonly GivenReason[] = [];

/** `Other` closes the list without a heading. */
function headingOf(under: ReasonGroup['under']): string | null {
  if (under === 'include') return t('screening', 'criteriaInclusion');
  if (under === 'exclude') return t('screening', 'criteriaExclusion');
  if (under === 'usual') return t('screeningRead', 'reasonsUsual');
  return under === 'gone' ? t('screeningRead', 'reasonsGone') : null;
}

const ROW =
  'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left leading-5 text-foreground [@media(pointer:coarse)]:py-3';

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

export function ReasonQuestion({criteria, reasons, given = NONE, asked, headingId, onPick}: ReasonQuestionProps) {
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
                        className={cn(ROW, 'hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring')}
                      >
                        {row}
                      </button>
                    ) : (
                      <div className={ROW}>{row}</div>
                    )}
                  </li>
                );
              })}
              {lines.map((line) => (
                // Under the text of the numbered rows.
                <li key={line} className="py-1.5 pl-9 pr-2 leading-5 text-foreground">
                  {line}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
