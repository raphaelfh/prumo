/**
 * A text of the record with its key terms underlined. Plain spans, without role, title or
 * description: a screen reader would say them at every word, and Criteria gives the same in words.
 */
import {useContext, type ReactNode} from 'react';

import {cn} from '@/lib/utils';

import {MarksContext, termLine} from './termLines';

/** Forced colours drop a tint, so there a lit word takes the system's highlight, as a chosen pill does. */
const LIT =
  'bg-foreground/15 forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:decoration-[HighlightText] forced-colors:forced-color-adjust-none';

export function MarkedText({text}: {text: string}) {
  const drawn = useContext(MarksContext);
  if (drawn === null) return text;
  const pieces: ReactNode[] = [];
  let at = 0;
  for (const {start, end, look, criteria} of drawn.marks.get(text) ?? []) {
    const isLit = drawn.lit !== null && criteria.includes(drawn.lit);
    if (!drawn.shown && !isLit) continue;
    pieces.push(
      text.slice(at, start),
      <span key={start} data-key-term={isLit ? 'lit' : ''} className={cn(termLine(look), isLit && LIT)}>
        {text.slice(start, end)}
      </span>,
    );
    at = end;
  }
  return (
    <span data-key-term-text="">
      {pieces}
      {text.slice(at)}
    </span>
  );
}
