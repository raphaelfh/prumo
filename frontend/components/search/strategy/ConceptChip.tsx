/** The number of a concept in its colour. Drawn only: the caller says the words. */
import {classesOf, type ConceptSign} from '@/lib/search/conceptSigns';
import {cn} from '@/lib/utils';

interface ConceptChipProps {
  sign: Pick<ConceptSign, 'number' | 'hue'>;
  /** What it stands on: the page, or the fill of its own concept. */
  on: 'page' | 'fill';
}

export function ConceptChip({sign, on}: ConceptChipProps) {
  const {fill, ink} = classesOf(sign.hue);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid size-5 shrink-0 place-items-center rounded-md text-[11px] font-semibold tabular-nums',
        on === 'page' ? fill : 'bg-background',
        ink,
      )}
    >
      {sign.number}
    </span>
  );
}
