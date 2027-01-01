/**
 * The bar that closes a record: Exclude, Maybe, Include, always in this order and place; Note; and
 * the line, for the last record or one message. It only draws: `useAnswerKeys` decides what a press
 * does, and the caller what the line has to say.
 *
 * Full text has no Maybe: the middle is empty, or Not retrieved. Without a PDF there are Add PDF and
 * Not retrieved alone. While the reason of an Exclude is asked, the line says where, and there is
 * only Cancel, in the place of Exclude.
 *
 * By its own width: one row from 50rem, or 64rem where a reason stands in the line; from 35rem the
 * line stands above the answers; under that there are three rows, the middle one with Criteria.
 * Each layout has one height, whatever the line holds: 40px, two lines of a message. So why an
 * answer was not saved, which can be longer, stands above the bar, where it takes room from the
 * text and moves no button.
 */
import {useId, useRef, type ReactNode, type Ref} from 'react';

import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {useMessagesAbove} from '@/hooks/useMessagesAbove';
import {t} from '@/lib/copy';
import {TITLE_ANSWERS} from '@/lib/screening/recordMode';
import {cn} from '@/lib/utils';

import {decisionLabel} from '../ScreeningParts';
import {AnswerMark, type Answer} from './AnswerMark';

export interface AnswerBarProps {
  /** Changes with the record: a press that began on one never ends as an answer to the next. */
  turn?: number;
  /** Full text: the line may hold a reason, so it keeps its own row on a wider bar. */
  hasReasons?: boolean;
  /** Left out where the record takes no answer. */
  answers?: {
    onAnswer: (answer: Answer) => void;
    /** Left out, the three of title/abstract. One that is not offered leaves its place empty. */
    offered?: readonly Answer[];
    /** Look again: the answer that stands reads "Keep Exclude". */
    keep?: Answer;
    /** A settled record: what does not keep it reads "Change to Exclude". */
    changes?: boolean;
    /** The answer of this record that is not saved. */
    unsaved?: Answer;
    /** A full text without a PDF: Add PDF stands first, and shares the width with Not retrieved. */
    onAddPdf?: () => void;
    /** It gets the focus back when the upload is closed without a file. */
    addPdfRef?: Ref<HTMLButtonElement>;
  };
  /** The reason is asked: in the panel, or in the list above the bar. `isRefused`: a press met answers still being saved. */
  asking?: {above: boolean; isRefused?: boolean; onCancel: () => void};
  /** Look again at an Exclude of full text: its reason alone. */
  onChangeReason?: () => void;
  /** The button that asks for the reason: Change reason where there is one, else Exclude. */
  askRef?: Ref<HTMLButtonElement>;
  onSkip?: () => void;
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
  /** What the line holds with nothing to say: the last record, or in To resolve both answers. */
  children?: ReactNode;
}

const ANSWERS = [
  {answer: 'exclude', letter: 'E', place: 'col-start-1'},
  {answer: 'maybe', letter: 'M', place: 'col-start-2'},
  {answer: 'not_retrieved', letter: 'N', place: 'col-start-2'},
  {answer: 'include', letter: 'I', place: 'col-start-3'},
] as const;

const NEUTRAL = 'border-input bg-background hover:bg-muted/50 active:bg-muted';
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
  not_retrieved: {rest: NEUTRAL, recorded: 'border-2 border-muted-foreground bg-muted active:bg-muted'},
} as const;

const ANSWER_BUTTON =
  'inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-1 text-[13px] font-medium text-foreground transition-colors duration-75 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background @[35rem]/answerbar:h-10 [@media(pointer:coarse)]:h-11';
const PLACES =
  'grid w-full gap-2 @[35rem]/answerbar:order-1 @[35rem]/answerbar:w-auto @[35rem]/answerbar:shrink-0';
// Wider than its place are only Not retrieved with its key, and the kept answer.
const THREE =
  'grid-cols-[repeat(3,minmax(max-content,1fr))] @[35rem]/answerbar:grid-cols-[repeat(3,minmax(7.5rem,max-content))] @[35rem]/answerbar:[@media(pointer:coarse)]:grid-cols-[repeat(3,minmax(7rem,max-content))]';

/** From which width the line stands beside the answers. */
const ONE_ROW = {
  plain: {
    bar: '@[50rem]/answerbar:flex-nowrap',
    line: '@[50rem]/answerbar:order-3 @[50rem]/answerbar:w-auto @[50rem]/answerbar:flex-1 @[50rem]/answerbar:justify-end',
    change: '@[50rem]/answerbar:order-4',
  },
  reasons: {
    bar: '@[64rem]/answerbar:flex-nowrap',
    line: '@[64rem]/answerbar:order-3 @[64rem]/answerbar:w-auto @[64rem]/answerbar:flex-1 @[64rem]/answerbar:justify-end',
    change: '@[64rem]/answerbar:order-4',
  },
} as const;

function Cancel({onCancel}: {onCancel: () => void}) {
  return (
    <div className={cn(PLACES, THREE)}>
      <button type="button" onKeyDown={refuseHeldEnter} onClick={onCancel} className={cn(ANSWER_BUTTON, 'col-start-1', NEUTRAL)}>
        {t('common', 'cancel')}
        <span className="hidden @[35rem]/answerbar:contents">
          <KbdBadge keys={['Esc']} className="text-foreground" />
        </span>
      </button>
    </div>
  );
}

function Answers({
  answers: {onAnswer, offered = TITLE_ANSWERS, keep, changes = false, unsaved, onAddPdf, addPdfRef},
  excludeRef,
  notSavedId,
}: {
  answers: NonNullable<AnswerBarProps['answers']>;
  excludeRef?: Ref<HTMLButtonElement>;
  notSavedId: string;
}) {
  return (
    <div
      role="group"
      aria-label={t('screeningRead', 'yourAnswer')}
      className={cn(PLACES, onAddPdf ? 'grid-cols-2' : THREE)}
    >
      {onAddPdf && (
        <button ref={addPdfRef} type="button" onKeyDown={refuseHeldEnter} onClick={onAddPdf} className={cn(ANSWER_BUTTON, 'px-3', NEUTRAL)}>
          {t('screeningRead', 'addPdf')}
        </button>
      )}
      {ANSWERS.filter(({answer}) => offered.includes(answer)).map(({answer, letter, place}) => {
        const kept = answer === keep;
        const failed = answer === unsaved;
        // Enter works also while single keys are off.
        const hint = kept ? '↵' : letter;
        const label = decisionLabel(answer);
        return (
          <button
            key={answer}
            ref={answer === 'exclude' ? excludeRef : undefined}
            type="button"
            aria-describedby={failed ? notSavedId : undefined}
            onKeyDown={refuseHeldEnter}
            onClick={() => onAnswer(answer)}
            className={cn(
              ANSWER_BUTTON,
              place,
              // The longest label: its place grows where that does not fit.
              kept && 'gap-1 @[35rem]/answerbar:px-2',
              kept || failed ? HUES[answer].recorded : HUES[answer].rest,
              failed && 'border-dashed',
            )}
          >
            <AnswerMark answer={answer} />
            {changes && !kept ? (
              // Two lines: three of these beside each other have room on a phone, and for the line beside them.
              <span className="flex flex-col items-start leading-4">
                <span className="text-[11px] leading-3 font-normal">{t('screeningRead', 'changeTo')}</span>{' '}
                {label}
              </span>
            ) : kept ? (
              t('screeningRead', 'keepAnswer').replace('{{answer}}', label)
            ) : (
              label
            )}
            <span className="hidden @[35rem]/answerbar:contents">
              <KbdBadge
                keys={[hint]}
                className={cn('text-foreground', kept && 'min-w-0 border-0 bg-transparent px-0')}
              />
            </span>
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

export function AnswerBar({
  turn,
  hasReasons = false,
  answers,
  asking,
  onChangeReason,
  askRef,
  onSkip,
  note,
  onCriteria,
  notSaved,
  refusal,
  waits,
  saving,
  children,
}: AnswerBarProps) {
  const notSavedId = useId();
  const barRef = useRef<HTMLDivElement>(null);
  useMessagesAbove(barRef);
  const oneRow = ONE_ROW[hasReasons ? 'reasons' : 'plain'];
  let message = refusal ?? waits ?? (saving ? t('screeningRead', 'saving') : null);
  if (asking?.isRefused) message = t('screeningRead', 'saving');
  else if (asking) message = t('screeningRead', asking.above ? 'askAbove' : 'askInPanel');
  let line = children;
  if (notSaved && !asking) line = <NotSaved {...notSaved} id={notSavedId} />;
  else if (message) line = <p className="line-clamp-2 leading-5">{message}</p>;
  const changesReason = onChangeReason !== undefined && !asking;

  return (
    <div ref={barRef} className="shrink-0">
      {notSaved?.reason && !asking && (
        <div className="flex flex-col gap-1 border-t border-border/40 bg-background px-3 py-2 text-[13px] text-foreground">
          {notSaved.reason}
        </div>
      )}
      <div className="@container/answerbar border-t border-border/40 bg-background">
        {/* The padding is inside: a container is measured without its own. */}
        <div className={cn('flex flex-wrap items-center gap-2 p-3', oneRow.bar)}>
          <div
            className={cn(
              'flex h-10 w-full min-w-0 items-center text-[13px] text-foreground',
              oneRow.line,
              // From 35rem Change reason ends the line's own row; the rest does not fit beside them.
              changesReason && '@[35rem]/answerbar:w-auto @[35rem]/answerbar:grow @[35rem]/answerbar:basis-3/5',
            )}
          >
            {line}
          </div>
          {asking ? (
            // The row of Criteria and Note, which keeps its height.
            <div className="h-10 w-full @[35rem]/answerbar:hidden [@media(pointer:coarse)]:h-9" />
          ) : (
            <>
              {onCriteria && (
                <Button type="button" variant="outline" className="@[35rem]/answerbar:hidden" onClick={onCriteria}>
                  {t('screeningRead', 'criteria')}
                </Button>
              )}
              {changesReason && (
                <Button
                  ref={askRef}
                  type="button"
                  variant="outline"
                  className={cn('shrink-0', oneRow.change)}
                  onKeyDown={refuseHeldEnter}
                  onClick={onChangeReason}
                >
                  {t('screeningRead', 'changeReason')}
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
              {onSkip && (
                <Button
                  type="button"
                  variant="ghost"
                  className="shrink-0 @[35rem]/answerbar:order-2"
                  onKeyDown={refuseHeldEnter}
                  onClick={onSkip}
                >
                  {t('screeningRead', 'skip')}
                </Button>
              )}
            </>
          )}
          {asking && <Cancel onCancel={asking.onCancel} />}
          {answers && !asking && (
            <Answers
              key={turn}
              answers={answers}
              excludeRef={changesReason ? undefined : askRef}
              notSavedId={notSavedId}
            />
          )}
        </div>
      </div>
    </div>
  );
}
