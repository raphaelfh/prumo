/** What a selected word can be a key term of, in the order of the menu. */
import {t} from '@/lib/copy';
import type {KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';

import type {CriterionRow} from './termMarks';
import {termKey} from './termMatch';

export interface TermTarget {
  /** The number the criterion has on the page. */
  number: number | null;
  label: string;
  criterionId: string | null;
  element: KeyTermRead['element'];
  /** Whether the person has the word there already. Only their own list is asked: a colleague's is not told. */
  has: (text: string) => boolean;
}

/** Names a target in a list of them. */
export const targetValue = ({criterionId, element}: Pick<TermTarget, 'criterionId' | 'element'>): string => {
  if (criterionId !== null) return `criterion:${criterionId}`;
  return element === null ? 'none' : `element:${element}`;
};

/** A criterion of the page that the terms do not know is of another protocol, and is left out. */
export function termTargets(rows: readonly CriterionRow[], read: KeyTermsRead): TermTarget[] {
  const mine = read.terms.filter((term) => term.mine);
  const target = (part: Partial<TermTarget> & {label: string}): TermTarget => {
    const {number = null, criterionId = null, element = null, label} = part;
    const there = mine.filter((term) => term.criterion_id === criterionId && term.element === element);
    return {number, label, criterionId, element, has: (text) => there.some((term) => termKey(term.text) === termKey(text))};
  };
  return [
    ...rows.flatMap(({number, side, text}) => {
      const criterion = read.criteria.find((known) => known.side === side && known.text === text);
      return criterion ? [target({number, label: text, criterionId: criterion.id})] : [];
    }),
    ...read.elements.map(({key, label}) => target({label, element: key})),
    target({label: t('keyTerms', 'noCriterion')}),
  ];
}
