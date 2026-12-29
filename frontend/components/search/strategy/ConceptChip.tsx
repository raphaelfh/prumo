/** The number of a concept in its colour. Drawn only, not copied: the caller says the words. */
import {classesOf, type ConceptSign} from '@/lib/search/conceptSigns';
import {cn} from '@/lib/utils';

interface ConceptChipProps {
  /** Without a number it is not in the strategy. */
  sign: Pick<ConceptSign, 'hue'> & {number: number | null};
  /** What it stands on: the page, or the fill of its own concept. */
  on: 'page' | 'fill';
}

export function ConceptChip({sign, on}: ConceptChipProps) {
  const {fill, ink} = classesOf(sign.hue);
  return (
    <span
      aria-hidden="true"
      className={cn(
        // A block inside the line, not a grid or a flex box: those break the line when it is copied.
        'inline-block h-5 w-5 shrink-0 rounded-md text-center text-[11px] leading-5 select-none font-semibold tabular-nums',
        on === 'page' ? fill : 'bg-background',
        ink,
      )}
    >
      {sign.number ?? '–'}
    </span>
  );
}
