/**
 * The bar under the copies, outside their scroll: Different on the left, Same record on the
 * right, both neutral. Between them (above them under 800px) two lines keep their room for
 * what the last answer did, with Undo, and for a refusal or why the keys wait: nothing moves.
 */
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

export interface AnswerButtons {
  differentLabel: string;
  sameLabel: string;
  /** False with nothing ticked. */
  canSame: boolean;
  onDifferent: () => void;
  onSame: () => void;
}

interface Props {
  /** Undefined with no group on screen: the last answer can still be taken back. */
  answers?: AnswerButtons;
  busy: boolean;
  narrow: boolean;
  result: string | null;
  onUndo?: () => void;
  note: string | null;
}

export function DuplicateAnswerBar({answers, busy, narrow, result, onUndo, note}: Props) {
  const side = narrow ? 'min-w-0 flex-1' : 'shrink-0';
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-x-3 gap-y-2 border-t border-border/40 bg-background p-3',
        narrow && 'flex-wrap',
      )}
    >
      {answers && (
        <Button variant="outline" className={side} disabled={busy} onClick={answers.onDifferent}>
          {answers.differentLabel}
          <KbdBadge keys={['D']} />
        </Button>
      )}
      <div
        className={cn(
          'flex min-h-12 min-w-0 flex-col justify-center text-[13px]',
          narrow ? 'order-first w-full' : 'flex-1 items-center text-center',
        )}
      >
        <p className="flex min-h-7 items-center gap-2 text-foreground">
          {result}
          {onUndo && (
            <Button variant="ghost" disabled={busy} onClick={onUndo}>
              {t('duplicates', 'undo')}
              <KbdBadge keys={['U']} />
            </Button>
          )}
        </p>
        <p className="min-h-5 text-muted-foreground">{note}</p>
      </div>
      {answers && (
        <Button variant="outline" className={side} disabled={busy || !answers.canSame} onClick={answers.onSame}>
          <span className="truncate">{answers.sameLabel}</span>
          <KbdBadge keys={['S']} />
        </Button>
      )}
    </div>
  );
}
