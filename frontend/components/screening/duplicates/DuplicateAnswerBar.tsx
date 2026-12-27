/**
 * The bar under the copies, outside their scroll: Different on the left, Same record on the
 * right, both neutral. Two lines keep their room for what the last answer did, with Undo, and
 * for a refusal or why the keys wait, so nothing moves: between the buttons where the bar is
 * wide, else above them. The buttons stand on the same bottom edge in both, and side by side:
 * under 36rem the Same button says only how many go, and the line above how many are asked next.
 * There only the first line keeps its room, and a refusal adds the second.
 */
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

export interface AnswerButtons {
  differentLabel: string;
  sameLabel: string;
  /** `sameLabel` in two parts: a narrow bar has room for the first only. */
  sameParts: {label: string; more: string | null};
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
  return (
    <div className="@container/answers shrink-0 border-t border-border/40 bg-background p-3">
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 @[56rem]/answers:flex-nowrap">
        {answers && (
          <Button variant="outline" className={cn('shrink-0', narrow && 'grow')} disabled={busy} onClick={answers.onDifferent}>
            {answers.differentLabel}
            <KbdBadge keys={['D']} />
          </Button>
        )}
        <div className="order-first w-full min-w-0 text-[13px] @[56rem]/answers:order-none @[56rem]/answers:w-auto @[56rem]/answers:flex-1 @[56rem]/answers:text-center">
          <div className="flex min-h-7 items-center gap-2 text-foreground [@media(pointer:coarse)]:min-h-9 @[56rem]/answers:justify-center">
            {result && <p>{result}</p>}
            {onUndo && (
              <Button variant="ghost" disabled={busy} onClick={onUndo}>
                {t('duplicates', 'undo')}
                <KbdBadge keys={['U']} />
              </Button>
            )}
            {answers?.sameParts.more && (
              <span aria-hidden="true" className="ml-auto truncate text-muted-foreground @[36rem]/answers:hidden">
                {answers.sameParts.more}
              </span>
            )}
          </div>
          <p className="text-muted-foreground @[36rem]/answers:min-h-5">{note}</p>
        </div>
        {answers && (
          <Button
            variant="outline"
            className={cn('min-w-0', narrow && 'grow')}
            aria-label={answers.sameLabel}
            disabled={busy || !answers.canSame}
            onClick={answers.onSame}
          >
            <span className="truncate">
              {answers.sameParts.label}
              {answers.sameParts.more && (
                <span className="hidden @[36rem]/answers:inline">{`. ${answers.sameParts.more}`}</span>
              )}
            </span>
            <KbdBadge keys={['S']} />
          </Button>
        )}
      </div>
    </div>
  );
}
