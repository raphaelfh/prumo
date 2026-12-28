/** A button that goes away with the focus in it: `onGone` is told, so that the focus never falls to the body. */
import {useLayoutEffect, useRef, type ReactNode} from 'react';

interface MayGoProps {
  onGone: () => void;
  className?: string;
  children: ReactNode;
}

export function MayGo({onGone, className, children}: MayGoProps) {
  const box = useRef<HTMLSpanElement>(null);
  const gone = useRef(onGone);
  useLayoutEffect(() => {
    gone.current = onGone;
  });
  useLayoutEffect(() => {
    const node = box.current;
    // Runs while the button is still in the page.
    return () => {
      if (node?.contains(document.activeElement)) gone.current();
    };
  }, []);
  return (
    <span ref={box} className={className}>
      {children}
    </span>
  );
}
