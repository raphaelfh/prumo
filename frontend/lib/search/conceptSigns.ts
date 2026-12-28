/** The two signs of a concept, its number and its colour, and the classes of each colour. */
import type {ConceptHues, Hue} from '@/lib/search/conceptHues';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

export interface ConceptSign {
  id: string;
  name: string;
  /** Its place in the document, from 1. */
  number: number;
  /** `null`: neutral. */
  hue: Hue | null;
}

/** In document order; `[]` for a text strategy or none. An id the map does not know is neutral. */
export function conceptSigns(document: StrategyDocument | null, hues: ConceptHues): ConceptSign[] {
  if (document?.mode !== 'blocks') return [];
  return document.concepts.map(({id, name}, index) => ({id, name, number: index + 1, hue: hues.of.get(id) ?? null}));
}

/** Whole class names, so that Tailwind finds them. */
interface HueClasses {
  fill: string;
  hover: string;
  ink: string;
  /** The colour of an underline drawn as a border. */
  line: string;
}

const HUE_CLASSES: Record<Hue, HueClasses> = {
  population: {
    fill: 'bg-pico-population-soft',
    hover: 'hover:bg-pico-population-soft/70',
    ink: 'text-pico-population',
    line: 'border-pico-population',
  },
  index: {
    fill: 'bg-pico-index-soft',
    hover: 'hover:bg-pico-index-soft/70',
    ink: 'text-pico-index',
    line: 'border-pico-index',
  },
  comparator: {
    fill: 'bg-pico-comparator-soft',
    hover: 'hover:bg-pico-comparator-soft/70',
    ink: 'text-pico-comparator',
    line: 'border-pico-comparator',
  },
  outcomes: {
    fill: 'bg-pico-outcomes-soft',
    hover: 'hover:bg-pico-outcomes-soft/70',
    ink: 'text-pico-outcomes',
    line: 'border-pico-outcomes',
  },
};

const NEUTRAL_CLASSES: HueClasses = {
  fill: 'bg-muted',
  hover: 'hover:bg-muted/70',
  ink: 'text-foreground',
  line: 'border-muted-foreground',
};

/** A text marked as a concept's, with the `fill` and the `line` of its colour. */
export const MARK =
  // Important: what dims the list of an earlier query (`EARLIER`) mutes all in it, and muted grey is too weak on a fill.
  'text-foreground! rounded-t-[3px] border-b-2 px-0.5 box-decoration-clone ' +
  // The browser gives a `mark` its own yellow there; the query has none.
  'forced-colors:bg-[Canvas] forced-colors:text-[CanvasText]!';

export const classesOf = (hue: Hue | null): HueClasses => (hue ? HUE_CLASSES[hue] : NEUTRAL_CLASSES);
