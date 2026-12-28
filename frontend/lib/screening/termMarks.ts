/**
 * The key terms of one record: which places of its texts are underlined and how, and which terms
 * each criterion has there. Everything the screen says about key terms is read from this one count.
 */
import type {ScreeningCriteria} from '@/components/screening/title/CriteriaView';
import type {KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';

import {findTerms} from './termMatch';

/** What one page marks at most. */
const MAX_TERMS = 400;

export type CriterionSide = 'include' | 'exclude';
type Element = NonNullable<KeyTermRead['element']>;

/** How the line of a term looks: the element it is a word of, dashed for an exclusion criterion. */
export interface TermLook {
  element: Element | null;
  dashed: boolean;
}

export interface TermMark {
  start: number;
  end: number;
  look: TermLook;
  /** The criteria it answers to. */
  criteria: string[];
}

export interface ListedTerm {
  text: string;
  look: TermLook;
}

/** A found term of no criterion of today. `isGone`: its criterion or element has left the protocol. */
export interface OtherTerm extends ListedTerm {
  /** The name of the element it is a word of. */
  element: string | null;
  isGone: boolean;
}

export interface CriterionTerms {
  id: string;
  places: number;
  terms: ListedTerm[];
}

export interface TermsInRecord {
  /** By the text they are in. */
  marks: ReadonlyMap<string, readonly TermMark[]>;
  /** Null where the protocol of the terms has no such criterion: one of the two reads is older. */
  of: (side: CriterionSide, text: string) => CriterionTerms | null;
  others: OtherTerm[];
}

/** A criterion as the page numbers it: inclusion from 1, then exclusion. */
export interface CriterionRow {
  number: number;
  side: CriterionSide;
  text: string;
}

export function criterionRows({inclusion, exclusion}: ScreeningCriteria): CriterionRow[] {
  const sides = [
    ...[...new Set(inclusion)].map((text) => ({side: 'include' as const, text})),
    ...[...new Set(exclusion)].map((text) => ({side: 'exclude' as const, text})),
  ];
  return sides.map((row, at) => ({number: at + 1, ...row}));
}

/** The criteria as the terms know them, numbered as a page numbers its own. */
export function rowsOf(read: KeyTermsRead): CriterionRow[] {
  const of = (wanted: CriterionSide) => read.criteria.filter(({side}) => side === wanted).map(({text}) => text);
  return criterionRows({inclusion: of('include'), exclusion: of('exclude')});
}

const nameOf = (side: CriterionSide, text: string) => `${side}\n${text}`;

/** Null when the rows and the terms are of one protocol, else what names this difference. */
export function protocolsDiffer(rows: readonly CriterionRow[], read: KeyTermsRead): string | null {
  const drawn = new Set(rows.map(({side, text}) => nameOf(side, text)));
  const known = new Set(read.criteria.map(({side, text}) => nameOf(side, text)));
  const missing = [...drawn, ...known].filter((name) => !(drawn.has(name) && known.has(name)));
  return missing.length > 0 ? missing.join('\n\n') : null;
}

/** The place of each criterion's id, the first where two share one. */
function criterionOrder(read: KeyTermsRead): ReadonlyMap<string, number> {
  const order = new Map<string, number>();
  read.criteria.forEach(({id}, at) => order.has(id) || order.set(id, at));
  return order;
}

/** Whether the protocol of today has no more what the term names. */
export function isGone(read: KeyTermsRead, {criterion_id: id, element}: Grouped): boolean {
  if (id !== null) return !read.criteria.some((criterion) => criterion.id === id);
  return (
    element !== null &&
    !read.elements.some(({key}) => key === element) &&
    ![...read.criteria, ...read.terms.filter(({origin}) => origin === 'protocol')].some((has) => has.element === element)
  );
}

type Grouped = Pick<KeyTermRead, 'criterion_id' | 'element'>;

export function termLook(read: KeyTermsRead, term: Grouped): TermLook {
  const criterion = read.criteria.find(({id}) => id === term.criterion_id);
  return criterion
    ? {element: criterion.element, dashed: criterion.side === 'exclude'}
    : {element: term.element, dashed: false};
}

export function termsInRecord(texts: readonly string[], read: KeyTermsRead): TermsInRecord {
  const order = criterionOrder(read);
  const rank = ({criterion_id: id}: Grouped) => (id === null ? Infinity : (order.get(id) ?? Infinity));

  const byText = new Map<string, KeyTermRead[]>();
  read.terms.slice(0, MAX_TERMS).forEach((term) => {
    const there = byText.get(term.text);
    if (there) there.push(term);
    else byText.set(term.text, [term]);
  });
  const wanted = [...byText.keys()];

  const places = new Map<string, number>();
  const found = new Set<KeyTermRead>();
  const marks = new Map<string, TermMark[]>();
  new Set(texts).forEach((text) => {
    const inText = findTerms(text, wanted).map(({start, end, fits, covers}): TermMark => {
      const named = (list: string[]) => list.flatMap((word) => byText.get(word) ?? []);
      const terms = named(fits);
      // The first criterion gives the line its look. The place answers to all of them, and to
      // those of the words under it: the text does have them.
      const first = terms.reduce((best, term) => (rank(term) < rank(best) ? term : best));
      const here = [...terms, ...named(covers)];
      const criteria = [...new Set(here.flatMap(({criterion_id: id}) => (id !== null && order.has(id) ? [id] : [])))];
      here.forEach((term) => found.add(term));
      criteria.forEach((id) => places.set(id, (places.get(id) ?? 0) + 1));
      return {start, end, look: termLook(read, first), criteria};
    });
    marks.set(text, inText);
  });

  const listed = new Map<string, ListedTerm[]>();
  const others: OtherTerm[] = [];
  // In the order the server gives them.
  byText.forEach((terms, text) =>
    terms.filter((term) => found.has(term)).forEach((term) => {
      const id = term.criterion_id;
      const line = {text, look: termLook(read, term)};
      if (id !== null && order.has(id)) listed.set(id, [...(listed.get(id) ?? []), line]);
      else others.push({...line, element: term.element && term.criterion_text, isGone: isGone(read, term)});
    }),
  );
  const inCriteria = new Set([...listed.values()].flat().map(({text}) => text));

  const ids = new Map(read.criteria.map(({id, side, text}) => [nameOf(side, text), id]));
  return {
    marks,
    of: (side, text) => {
      const id = ids.get(nameOf(side, text));
      return id === undefined ? null : {id, places: places.get(id) ?? 0, terms: listed.get(id) ?? []};
    },
    others: others.filter(({text}) => !inCriteria.has(text)),
  };
}
