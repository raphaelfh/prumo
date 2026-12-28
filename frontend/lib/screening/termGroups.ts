/** The key terms in the groups the Key terms view lists them in. */
import {t} from '@/lib/copy';
import type {KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';

import {type CriterionRow, isGone} from './termMarks';
import {termKey} from './termMatch';

export interface TermGroup {
  key: string;
  /** The number the criterion has on the page. */
  number: number | null;
  title: string;
  terms: KeyTermRead[];
}

/** Equal for two words that are one term, as the server has it. */
export const sameTerm = ({text, criterion_id: id, element}: Pick<KeyTermRead, 'text' | 'criterion_id' | 'element'>) =>
  JSON.stringify([termKey(text), id, element]);

/** The criteria in their order, then the terms of none, then those whose criterion or element has left the protocol. */
export function termGroups(terms: readonly KeyTermRead[], read: KeyTermsRead, rows: readonly CriterionRow[]): TermGroup[] {
  const known = new Map(read.criteria.map(({id}) => [id, read.criteria.find((first) => first.id === id)!]));
  const numberOf = (side: string, text: string) =>
    rows.find((row) => row.side === side && row.text === text)?.number ?? null;
  return [
    ...[...known.values()].map(({id, side, text}) => ({
      key: id,
      number: numberOf(side, text),
      title: text,
      terms: terms.filter((term) => term.criterion_id === id),
    })),
    {
      key: 'others',
      number: null,
      title: t('keyTerms', 'groupOthers'),
      terms: terms.filter((term) => term.criterion_id === null && !isGone(read, term)),
    },
    {
      key: 'gone',
      number: null,
      title: t('keyTerms', 'groupGone'),
      terms: terms.filter((term) => isGone(read, term)),
    },
  ].filter((group) => group.terms.length > 0);
}
