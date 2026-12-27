/** The query as the server wrote it, each concept's part in its colour with its number; plain when it cannot be cut. */
import type {ReactElement} from 'react';

import {classesOf, type ConceptSign} from '@/lib/search/conceptSigns';
import {queryParts} from '@/lib/search/queryParts';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';

interface QueryTextProps {
  /** The strategy that `queryText` is of. */
  document: StrategyDocument;
  queryText: string;
  signs: ConceptSign[];
}

export function QueryText({document, queryText, signs}: QueryTextProps): ReactElement {
  const parts = queryParts(document, queryText);
  if (!parts) return <>{queryText}</>;
  return (
    <>
      {parts.map(({text, conceptId}) => {
        const sign = signs.find(({id}) => id === conceptId);
        if (!sign) return text;
        const {fill, line} = classesOf(sign.hue);
        return (
          <span
            key={sign.id}
            data-n={sign.number}
            className={cn('concept-number rounded-t-[3px] border-b-2 px-0.5 box-decoration-clone', fill, line)}
          >
            {text}
          </span>
        );
      })}
    </>
  );
}
