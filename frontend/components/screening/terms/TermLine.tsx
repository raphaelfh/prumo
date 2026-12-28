/**
 * One line about key terms, just above the answer bar, where Criteria is not there to say it. It
 * covers text and moves nothing. It goes with a press elsewhere or a scroll, never by time and not
 * with Tab. It is no menu and no dialog: the answer keys work beside it.
 */
import {useEffect, useRef, type ReactNode} from 'react';

interface TermLineProps {
  onGone: () => void;
  /** Whether the page itself scrolled there, to show the words. */
  isOwnScroll: (scrolled: EventTarget | null) => boolean;
  children: ReactNode;
}

export function TermLine({onGone, isOwnScroll, children}: TermLineProps) {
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
      {children}
    </div>
  );
}
