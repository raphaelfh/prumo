/**
 * The bar that closes a title/abstract record: Exclude, Maybe, Include, always in this order and
 * place; Note; and the line, for the last record or one message. It only draws: `useAnswerKeys`
 * decides what a press does, and the caller what the line has to say.
 *
 * By its own width: one row from 50rem; from 35rem the line stands above the answers; under that
 * there are three rows, the middle one with Criteria. Each layout has one height, whatever the
 * line holds: 40px, two lines of a message. So why an answer was not saved, which can be longer,
 * stands above the bar, where it takes room from the text and moves no button.
 */
import {useId, type ReactNode, type Ref} from 'react';

import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {useSingleKeys} from '@/lib/singleKeys';
import {cn} from '@/lib/utils';

import {decisionLabel} from '../ScreeningParts';
import {AnswerMark, type Answer} from './AnswerMark';

export interface AnswerBarProps {
  /** Changes with the record: a press that began on one never ends as an answer to the next. */
  turn?: number;
  /** Left out where the record takes no answer. */
  answers?: {
    onAnswer: (answer: Answer) => void;
    /** Left out, all three. One that is not offered leaves its place empty. */
    offered?: readonly Answer[];
    /** Look again: the answer that stands reads "Keep Exclude". */
    keep?: Answer;
    /** The answer of this record that is not saved. */
    unsaved?: Answer;
  };
  note?: {open: boolean; disabled?: boolean; onToggle: () => void};
  /** Left out where Criteria is in the panel. */
  onCriteria?: () => void;
  notSaved?: {
    /** The record it is about, when that is not the open one. */
    record?: string;
    reason?: ReactNode;
    /** Left out when the answer has to be given again. */
    onRetry?: () => void;
    retryRef?: Ref<HTMLButtonElement>;
    onOpenSetup?: () => void;
  };
  refusal?: string | null;
  /** Why the keys wait. */
  waits?: string | null;
  saving?: boolean;
  /** What the line holds with nothing to say: the last record, or in Second look both answers. */
  children?: ReactNode;
}

const ANSWERS = [
  {answer: 'exclude', letter: 'E', place: 'col-start-1'},
  {answer: 'maybe', letter: 'M', place: 'col-start-2'},
  {answer: 'include', letter: 'I', place: 'col-start-3'},
] as const;

const HUES = {
  exclude: {
    rest: 'border-answer-exclude bg-answer-exclude/8 hover:bg-answer-exclude/14 active:bg-answer-exclude/20',
    recorded: 'border-2 border-answer-exclude bg-answer-exclude/16 active:bg-answer-exclude/20',
  },
  maybe: {
    rest: 'border-answer-maybe bg-answer-maybe/8 hover:bg-answer-maybe/14 active:bg-answer-maybe/20',
    recorded: 'border-2 border-answer-maybe bg-answer-maybe/16 active:bg-answer-maybe/20',
  },
  include: {
    rest: 'border-answer-include bg-answer-include/8 hover:bg-answer-include/14 active:bg-answer-include/20',
    recorded: 'border-2 border-answer-include bg-answer-include/16 active:bg-answer-include/20',
  },
} as const;

function Answers({
  answers: {onAnswer, offered, keep, unsaved},
  notSavedId,
}: {
  answers: NonNullable<AnswerBarProps['answers']>;
  notSavedId: string;
}) {
  const singleKeys = useSingleKeys();
  return (
    <div
      role="group"
      aria-label={t('screeningRead', 'yourAnswer')}
      className="grid w-full grid-cols-[repeat(3,minmax(max-content,1fr))] gap-2 @[35rem]/answerbar:order-1 @[35rem]/answerbar:w-auto @[35rem]/answerbar:shrink-0 @[35rem]/answerbar:grid-cols-[repeat(3,7.5rem)] @[35rem]/answerbar:[@media(pointer:coarse)]:grid-cols-[repeat(3,7rem)]"
    >
      {ANSWERS.filter(({answer}) => !offered || offered.includes(answer)).map(({answer, letter, place}) => {
        const kept = answer === keep;
        const failed = answer === unsaved;
        // Enter works also while single keys are off.
        const hint = kept ? '↵' : singleKeys ? letter : null;
        const label = decisionLabel(answer);
        return (
          <button
            key={answer}
            type="button"
            aria-describedby={failed ? notSavedId : undefined}
            onKeyDown={refuseHeldEnter}
            onClick={() => onAnswer(answer)}
            className={cn(
              'inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-1 text-[13px] font-medium text-foreground transition-colors duration-75 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              '@[35rem]/answerbar:h-10 [@media(pointer:coarse)]:h-11',
              place,
              // The longest label, in the same width as the others.
              kept && 'gap-1 px-0',
              kept || failed ? HUES[answer].recorded : HUES[answer].rest,
              failed && 'border-dashed',
            )}
          >
            <AnswerMark answer={answer} />
            {kept ? t('screeningRead', 'keepAnswer').replace('{{answer}}', label) : label}
            {hint && (
              <span className="hidden @[35rem]/answerbar:contents">
                <KbdBadge
                  keys={[hint]}
                  className={cn('text-foreground', kept && 'min-w-0 border-0 bg-transparent px-0')}
                />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function NotSaved({
  id,
  record,
  onRetry,
  retryRef,
  onOpenSetup,
}: NonNullable<AnswerBarProps['notSaved']> & {id: string}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <p id={id} className="flex min-w-0 gap-1 font-medium text-destructive">
        <span className="shrink-0">{t('screeningRead', record ? 'notSavedOf' : 'notSaved')}</span>
        {record && <span className="truncate">{record}</span>}
      </p>
      {onOpenSetup && (
        <Button type="button" variant="outline" size="xs" className="shrink-0" onClick={onOpenSetup}>
          {t('screeningRead', 'openSetup')}
        </Button>
      )}
      {onRetry && (
        <Button ref={retryRef} type="button" size="xs" className="shrink-0" onClick={onRetry}>
          {t('screeningRead', 'retry')}
        </Button>
      )}
    </div>
  );
}

export function AnswerBar({turn, answers, note, onCriteria, notSaved, refusal, waits, saving, children}: AnswerBarProps) {
  const notSavedId = useId();
  const message = refusal ?? waits ?? (saving ? t('screeningRead', 'saving') : null);
  let line = children;
  if (notSaved) line = <NotSaved {...notSaved} id={notSavedId} />;
  else if (message) line = <p className="line-clamp-2 leading-5">{message}</p>;

  return (
    <>
      {notSaved?.reason && (
        <div className="flex shrink-0 flex-col gap-1 border-t border-border/40 bg-background px-3 py-2 text-[13px] text-foreground">
          {notSaved.reason}
        </div>
      )}
      <div className="@container/answerbar shrink-0 border-t border-border/40 bg-background">
        {/* The padding is inside: a container is measured without its own. */}
        <div className="flex flex-wrap items-center gap-2 p-3 @[50rem]/answerbar:flex-nowrap">
          <div className="flex h-10 w-full min-w-0 items-center text-[13px] text-foreground @[50rem]/answerbar:order-3 @[50rem]/answerbar:w-auto @[50rem]/answerbar:flex-1 @[50rem]/answerbar:justify-end">
            {line}
          </div>
          {onCriteria && (
            <Button type="button" variant="outline" className="@[35rem]/answerbar:hidden" onClick={onCriteria}>
              {t('screeningRead', 'criteria')}
            </Button>
          )}
          {note && (
            <Button
              type="button"
              variant="ghost"
              className="shrink-0 @[35rem]/answerbar:order-2"
              aria-expanded={note.open}
              disabled={note.disabled}
              onClick={note.onToggle}
            >
              {t('screeningRead', 'note')}
            </Button>
          )}
          {answers && <Answers key={turn} answers={answers} notSavedId={notSavedId} />}
        </div>
      </div>
    </>
  );
}
