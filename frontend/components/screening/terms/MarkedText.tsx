/**
 * A text of the record with its key terms underlined, and over them the words of the lit quote of the AI. Plain spans, without role, title or
 * description: a screen reader would say them at every word, and Criteria gives the same in words.
 */
import {useContext, type ReactNode} from 'react';

import {cn} from '@/lib/utils';

import {AiLightContext, MarksContext, termLine} from './termLines';

/** Forced colours drop a tint, so there a lit word takes the system's highlight, as a chosen pill does. */
const LIT =
  'bg-foreground/15 forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:decoration-[HighlightText] forced-colors:forced-color-adjust-none';

interface MarkedTextProps {
  text: string;
  source: 'title' | 'abstract';
  /** Where `text` begins in its source. */
  start?: number;
}

export function MarkedText({text, source, start: offset = 0}: MarkedTextProps) {
  const drawn = useContext(MarksContext);
  const {quote, isGrey} = useContext(AiLightContext);

  const within = (from: number, to: number): ReactNode => {
    const pieces: ReactNode[] = [];
    let at = from;
    for (const {start, end, look, criteria} of drawn?.marks.get(text) ?? []) {
      const isLit = drawn!.lit !== null && criteria.includes(drawn!.lit);
      const [first, last] = [Math.max(start, from), Math.min(end, to)];
      if (first >= last || (!drawn!.shown && !isLit)) continue;
      pieces.push(
        text.slice(at, first),
        <span key={first} data-key-term={isLit ? 'lit' : ''} className={cn(termLine(look, isGrey), isLit && LIT)}>
          {text.slice(first, last)}
        </span>,
      );
      at = last;
    }
    return (
      <>
        {pieces}
        {text.slice(at, to)}
      </>
    );
  };

  const place = (point: number) => Math.min(Math.max(point - offset, 0), text.length);
  const [from, to] = quote?.source === source ? [place(quote.start), place(quote.end)] : [0, 0];
  if (drawn === null && from === to) return text;
  return (
    <span data-key-term-text="">
      {from === to ? (
        within(0, text.length)
      ) : (
        <>
          {within(0, from)}
          <span data-ai-quote="" className={LIT}>
            {within(from, to)}
          </span>
          {within(to, text.length)}
        </>
      )}
    </span>
  );
}
