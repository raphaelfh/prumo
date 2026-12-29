/**
 * The key terms found in the open text, in words: under their criterion, and in one line those of
 * no criterion. Each has the line it has in the text, also while the lines there are hidden.
 */
import {Fragment, useContext, type ReactNode} from 'react';

import {t} from '@/lib/copy';
import type {ListedTerm, OtherTerm} from '@/lib/screening/termMarks';

import {AiLightContext, termLine} from './termLines';

function Terms<T extends ListedTerm>({terms, after}: {terms: readonly T[]; after?: (term: T) => ReactNode}) {
  const {isGrey} = useContext(AiLightContext);
  return terms.map((term, at) => (
    <Fragment key={at}>
      {at > 0 && ', '}
      <span data-key-term="" className={termLine(term.look, isGrey)}>
        {term.text}
      </span>
      {after?.(term)}
    </Fragment>
  ));
}

export function FoundTerms({terms}: {terms: readonly ListedTerm[]}) {
  if (terms.length === 0) return null;
  return (
    <p className="text-muted-foreground">
      {t('keyTerms', 'found')} <Terms terms={terms} />
    </p>
  );
}

export function AlsoUnderlined({terms}: {terms: readonly OtherTerm[]}) {
  if (terms.length === 0) return null;
  return (
    <p className="px-2 text-[13px] leading-5 text-muted-foreground wrap-anywhere">
      {t('keyTerms', 'alsoUnderlined')}{' '}
      <Terms
        terms={terms}
        after={({element, isGone}) => {
          if (isGone) return ` ${t('keyTerms', 'noLonger')}`;
          return element && ` ${t('keyTerms', 'ofElement').replace('{{element}}', () => element.toLowerCase())}`;
        }}
      />
    </p>
  );
}
