/**
 * The last record a person answered: its name, their answer, Look again and Undo. It only
 * draws; the answer bar and the home both use it. In the bar's one line the name is cut first,
 * the rest never; with `wrap` the buttons go under it before that.
 */
import {Button} from '@/components/ui/button';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import {decisionLabel} from '../ScreeningParts';
import {AnswerMark, type Answer} from './AnswerMark';

interface LastRecordProps {
  /** The record's short name, such as "Barros 2022". */
  record: string;
  answer: Answer;
  /** Left out on the record itself. */
  onLookAgain?: () => void;
  /** Left out when the answer cannot be taken back. */
  onUndo?: () => void;
  wrap?: boolean;
}

export function LastRecord({record, answer, onLookAgain, onUndo, wrap = false}: LastRecordProps) {
  return (
    <div className={cn('flex min-w-0 items-center gap-x-3 text-[13px]', wrap && 'flex-wrap gap-y-1')}>
      <p className="flex min-w-0 items-center gap-1">
        <span className="sr-only">{t('screeningRead', 'lastRecord')} </span>
        <span className="truncate">{record}.</span>{' '}
        <span className="flex shrink-0 items-center gap-1">
          <AnswerMark answer={answer} />
          {t('screeningRead', 'lastAnswer').replace('{{answer}}', decisionLabel(answer))}
        </span>
      </p>
      {/* Back by a button's own padding, so its text lines up when it stands under the name. */}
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
    </div>
  );
}
