/** Which concept each colour and number of the marks below it is. */
import {ConceptChip} from '@/components/search/strategy/ConceptChip';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {ConceptSign} from '@/lib/search/conceptSigns';

/** `signs`: of the concepts that have a term. */
export function ConceptKey({signs}: {signs: ConceptSign[]}) {
  if (signs.length === 0) return null;
  return (
    <ul role="list" aria-label={t('strategy', 'conceptsKey')} className="flex flex-wrap gap-x-3 gap-y-1">
      {signs.map((sign) => (
        <li key={sign.id} className="relative inline-flex max-w-full items-baseline gap-1">
          <span className="sr-only">{fill(t('strategy', 'numberedConcept'), {n: sign.number})}</span>
          <ConceptChip sign={sign} on="page" />{' '}
          <span className="min-w-0 break-words">{sign.name}</span>
        </li>
      ))}
    </ul>
  );
}
