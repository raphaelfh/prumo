/** A text with the words of each concept marked in its colour, and its number after the first of them. */
import type {ReactElement} from 'react';

import {classesOf, type ConceptSign} from '@/lib/search/conceptSigns';
import type {Piece} from '@/lib/search/conceptWords';
import {cn} from '@/lib/utils';

interface MarkedTextProps {
  text: string;
  /** The texts read before this one as one whole; a concept marked there has its number already. */
  earlier?: readonly string[];
  find: (text: string) => Piece[];
  signs: ConceptSign[];
}

const NONE: readonly string[] = [];

export function MarkedText({text, earlier = NONE, find, signs}: MarkedTextProps): ReactElement {
  const before = new Set(earlier.flatMap(find).map(({conceptId}) => conceptId));
  const pieces = find(text);
  return (
    <>
      {pieces.map((piece, index) => {
        const sign = signs.find(({id}) => id === piece.conceptId);
        if (!sign) return piece.text;
        const isFirst = !before.has(sign.id) && pieces.findIndex(({conceptId}) => conceptId === sign.id) === index;
        const {fill, line} = classesOf(sign.hue);
        return (
          <mark
            key={index}
            // Drawn only: a reader hears the text as it was sent.
            role="none"
            data-n={isFirst ? sign.number : undefined}
            className={cn(
              // Over what dims the list of an earlier query (`EARLIER`): muted grey is too weak on a fill.
              'text-foreground! rounded-t-[3px] border-b-2 px-0.5 box-decoration-clone',
              fill,
              line,
              isFirst && 'concept-number',
            )}
          >
            {piece.text}
          </mark>
        );
      })}
    </>
  );
}
