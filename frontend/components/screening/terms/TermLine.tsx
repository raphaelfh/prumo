/**
 * One line about key terms, just above the answer bar, where Criteria is not there to say it. It
 * covers text and moves nothing. It goes with a press elsewhere or a scroll, never by time and not
 * with Tab. It is no menu and no dialog: the answer keys work beside it.
 */
import {useEffect, useRef} from 'react';

import {Button} from '@/components/ui/button';
import type {TermNote} from '@/hooks/screening/useTermWrites';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';

interface TermLineProps {
  note: TermNote;
  onGone: () => void;
  /** Whether the page itself scrolled there, to show the words. */
  isOwnScroll: (scrolled: EventTarget | null) => boolean;
  /** Undo or Retry was pressed: the button goes with the line. */
  onDone: () => void;
}

export function TermLine({note: {text, action}, onGone, isOwnScroll, onDone}: TermLineProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPress = ({target}: Event) => {
      if (!(target instanceof Node && ref.current?.contains(target))) onGone();
    };
    const onScroll = ({target}: Event) => {
      if (!isOwnScroll(target)) onGone();
    };
    document.addEventListener('pointerdown', onPress, {capture: true});
    document.addEventListener('scroll', onScroll, {capture: true});
    return () => {
      document.removeEventListener('pointerdown', onPress, {capture: true});
      document.removeEventListener('scroll', onScroll, {capture: true});
    };
  }, [onGone, isOwnScroll]);
  return (
    <div
      ref={ref}
      data-term-line=""
      className="absolute inset-x-0 bottom-0 z-10 flex min-h-10 items-center gap-2 border-t border-border bg-background px-4 py-1.5 text-[13px] leading-5 text-foreground wrap-anywhere"
    >
      <p className="min-w-0">{text}</p>
      {action && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0"
          onKeyDown={refuseHeldEnter}
          onClick={() => {
            onDone();
            action.run();
          }}
        >
          {t('screeningRead', action.kind)}
          <span className="sr-only">{t('keyTerms', 'aboutTerm').replace('{{term}}', () => action.word)}</span>
        </Button>
      )}
    </div>
  );
}
