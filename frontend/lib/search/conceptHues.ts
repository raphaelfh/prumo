/**
 * Which colour each concept of a strategy has. It is worked out as the page is
 * read and kept while it is open; it is stored nowhere.
 */
import type {Concept} from '@/lib/search/strategyDocument';

export type Hue = 'population' | 'index' | 'comparator' | 'outcomes';

/** `of`: concept id → its hue; `null` = neutral, and it stays so. Ids of removed concepts stay until `revision` grows. */
export interface ConceptHues {
  revision: number;
  of: ReadonlyMap<string, Hue | null>;
}

/** Before any document. */
export const NO_HUES: ConceptHues = {revision: -1, of: new Map()};

const OWN: Partial<Record<NonNullable<Concept['element']>, Hue>> = {
  population: 'population',
  index_models: 'index',
  comparator_models: 'comparator',
  outcomes: 'outcomes',
};
/** The order in which the others take them: a new strategy starts with Population and Index, so those go last. */
const FREE: readonly Hue[] = ['outcomes', 'comparator', 'index', 'population'];

/**
 * The hues once `concepts` are seen: the same object when nothing is new, so that it can be set while
 * rendering. Another `revision` first forgets the ids not in `concepts`.
 */
export function assignHues(
  known: ConceptHues,
  revision: number,
  concepts: readonly Pick<Concept, 'id' | 'element'>[],
): ConceptHues {
  const restarted = known.revision !== revision;
  if (!restarted && concepts.every(({id}) => known.of.has(id))) return known;
  const present = new Set(concepts.map(({id}) => id));
  const of = new Map(restarted ? [...known.of].filter(([id]) => present.has(id)) : known.of);

  for (const {id, element} of concepts) {
    const own = element && OWN[element];
    if (!own || of.has(id)) continue;
    // A second concept of one element waits, and is as a custom one.
    if (concepts.some((other) => other.element === element && of.has(other.id))) continue;
    const holder = [...of.keys()].find((other) => of.get(other) === own);
    if (holder !== undefined && present.has(holder)) {
      // Neither that one's colour moves, nor does this one take the colour of another element.
      of.set(id, null);
      continue;
    }
    if (holder !== undefined) of.delete(holder);
    of.set(id, own);
  }
  for (const {id} of concepts) {
    if (of.has(id)) continue;
    // Those of removed concepts are held too: Undo finds them.
    const held = new Set(of.values());
    of.set(id, FREE.find((hue) => !held.has(hue)) ?? null);
  }
  return {revision, of};
}
