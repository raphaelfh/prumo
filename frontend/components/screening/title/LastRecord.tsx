/**
 * What a person answered, with the reason of a full-text Exclude: on the open record
 * (`YourAnswer`), and on the last one (`LastRecord`). A reason is cut to the room there is.
 *
 * The last record a person answered, or settled: its name, their answer, Look again and Undo. It only
 * draws; the answer bar and the list both use it. In the bar's one line only the
 * reason and the name are cut; with `wrap` the answer, then the buttons, go under it before that.
 * Where the AI reads too (`ai`), its number and why it does not fit stand on a second line, so that the
 * name keeps its room. While a random check is open, how far that is has that line (`beside`). Both lines have their place before they come: nothing moves.
 */
import type {ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import {decisionLabel} from '../ScreeningParts';
import {AnswerMark, type Answer} from './AnswerMark';

/** `words` has the place of the answer. The answer and what stands before it are never cut. */
function Said({words, answer, reason}: {words: string; answer: Answer; reason?: string | null}) {
  const [before, after] = words.split('{{answer}}');
  const label = decisionLabel(answer);
  return (
    <span className={cn('flex items-center gap-1', reason ? 'min-w-0 max-w-full' : 'shrink-0')}>
      <AnswerMark answer={answer} />
      {reason ? (
        <>
          <span className="shrink-0">{`${before}${label},`}</span> <span className="truncate">{`${reason}${after}`}</span>
        </>
      ) : (
        `${before}${label}${after}`
      )}
    </span>
  );
}

interface YourAnswerProps {
  answer: Answer;
  reason?: string | null;
  /** What people agreed in a second look, not an answer of mine. */
  agreed?: boolean;
}

/** Look again: the answer that stands. */
export function YourAnswer({answer, reason, agreed = false}: YourAnswerProps) {
  return (
    <p className="flex min-w-0 text-[13px]">
      <Said words={t('screeningRead', agreed ? 'agreedIs' : 'yourAnswerIs')} answer={answer} reason={reason} />
    </p>
  );
}

interface LastRecordProps {
  /** The record's short name, such as "Barros 2022". */
  record: string;
  answer: Answer;
  /** What was settled in To resolve, not an answer of mine. */
  settled?: boolean;
  reason?: string | null;
  /** Left out on the record itself. */
  onLookAgain?: () => void;
  /** Left out when the answer cannot be taken back. */
  onUndo?: () => void;
  wrap?: boolean;
  /** `match`: null while there is none to show. */
  ai?: {match: number | null; why: string | null};
  beside?: ReactNode;
}

export function LastRecord({record, answer, settled = false, reason, onLookAgain, onUndo, wrap = false, ai, beside}: LastRecordProps) {
  if (beside) {
    return (
      <div className="flex w-full min-w-0 items-center gap-x-3 text-[13px]">
        <div className="flex min-h-10 min-w-0 flex-1 flex-col leading-5 @[50rem]/answerbar:items-end">
          <NameAndAnswer record={record} answer={answer} settled={settled} />
          {beside}
        </div>
        <Buttons onLookAgain={onLookAgain} onUndo={onUndo} />
      </div>
    );
  }
  if (ai) {
    return (
      <div className="flex w-full min-w-0 items-center gap-x-3 text-[13px]">
        <p className="flex min-h-10 min-w-0 flex-1 flex-col leading-5 @[50rem]/answerbar:items-end">
          <NameAndAnswer record={record} answer={answer} settled={settled} />
          {ai.match !== null && (
            <>
              {' '}
              <span className="flex max-w-full min-w-0 gap-1">
                <span className="shrink-0">
                  {t('screeningAi', 'title')} <span className="font-semibold tabular-nums">{ai.match}</span>
                </span>
                {ai.why && (
                  <>
                    {' '}
                    <span className="truncate text-muted-foreground">{ai.why}</span>
                  </>
                )}
              </span>
            </>
          )}
        </p>
        <Buttons onLookAgain={onLookAgain} onUndo={onUndo} />
      </div>
    );
  }
  return (
    <div className={cn('flex min-w-0 items-center gap-x-3 text-[13px]', wrap && 'flex-wrap gap-y-1')}>
      <p
        className={cn(
          'flex min-w-0 items-center gap-1 overflow-hidden',
          // On a phone the reason has the second of the bar's two lines, else a word of it would show.
          reason && (wrap ? 'flex-wrap' : 'flex-col items-start gap-0 leading-5 @[35rem]/answerbar:flex-row @[35rem]/answerbar:items-center @[35rem]/answerbar:gap-1'),
        )}
      >
        <span className="sr-only">{t('screeningRead', 'lastRecord')} </span>
        <span
          className={cn(
            'truncate',
            // Over the list, a long name leaves the two buttons their place on the same line.
            wrap && '@[45rem]/frame:max-w-[26rem]',
            reason && 'max-w-full',
            reason && !wrap && '@[35rem]/answerbar:max-w-[40%] @[35rem]/answerbar:shrink-0',
          )}
        >
          {record}.
        </span>{' '}
        <Said words={t('screeningRead', settled ? 'lastSettled' : 'lastAnswer')} answer={answer} reason={reason} />
      </p>
      <Buttons onLookAgain={onLookAgain} onUndo={onUndo} />
    </div>
  );
}

/** The first of two lines. */
function NameAndAnswer({record, answer, settled}: Pick<LastRecordProps, 'record' | 'answer' | 'settled'>) {
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1">
      <span className="sr-only">{t('screeningRead', 'lastRecord')} </span>
      <span className="truncate">{record}.</span> <Said words={t('screeningRead', settled ? 'lastSettled' : 'lastAnswer')} answer={answer} />
    </span>
  );
}

function Buttons({onLookAgain, onUndo}: Pick<LastRecordProps, 'onLookAgain' | 'onUndo'>) {
  return (
    // Back by a button's own padding, so its text lines up when it stands under the name.
    <span className="-ml-2 flex shrink-0 items-center empty:hidden [@media(pointer:coarse)]:-ml-3">
      {onLookAgain ? (
        <Button type="button" variant="ghost" size="xs" className="shrink-0" onClick={onLookAgain}>
          {t('screeningRead', 'lookAgain')}
        </Button>
      ) : null}
      {onUndo ? (
        <Button type="button" variant="ghost" size="xs" className="shrink-0" onKeyDown={refuseHeldEnter} onClick={onUndo}>
          {t('screeningRead', 'undo')}
        </Button>
      ) : null}
    </span>
  );
}
