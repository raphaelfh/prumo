/**
 * The strategy document as the browser handles it. `documentToSave` writes the
 * form the server stores (`backend/app/schemas/search_strategy.py`), so a
 * document it sends back can be told from somebody else's.
 */
import {hashKey} from '@tanstack/react-query';

import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {components} from '@/types/api/schema';

export type StrategyDocument = components['schemas']['StrategyRead']['document'];
export type BlocksStrategy = components['schemas']['BlocksStrategy'];
export type TextStrategy = components['schemas']['TextStrategy'];
export type Concept = components['schemas']['Concept'];
export type Term = Concept['terms'][number];
type ConceptProposal = components['schemas']['ConceptProposal'];
type PeerReview = components['schemas']['PeerReview'];

const NO_LIMITS = {dates: null, languages: null, types: null, humans: null};

/** In a term or heading a run of spaces is one; everywhere else only the ends are trimmed. */
export const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What the server strips from the ends of a text: `trim` leaves U+0085 (next line), and a document stored without it would never be the one sent. */
const strip = (text: string) => text.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');

const termToSave = (term: Term): Term =>
  term.kind === 'mesh'
    ? {...term, heading: collapse(term.heading), narrower: term.narrower ?? true}
    : {...term, text: collapse(term.text)};

const reasoned = <T extends {reason: string}>(limit: T | null | undefined) =>
  limit ? {...limit, reason: strip(limit.reason)} : null;

export function documentToSave({peer_review: review, ...document}: StrategyDocument): StrategyDocument {
  const shared = {
    // `QueryText` is not stripped. Without a review an older prumo reads no key it does not know.
    ...(review && {peer_review: {...review, name: strip(review.name), note: strip(review.note ?? '') || null}}),
    known_articles: document.known_articles.map((article) =>
      article.kind === 'doi' ? {...article, value: article.value.toLowerCase()} : article,
    ),
    reused: document.reused.map((source) => ({
      ...source,
      note: strip(source.note),
      reference: strip(source.reference),
    })),
  };
  if (document.mode === 'text') {
    return {...document, ...shared, limits_note: strip(document.limits_note ?? '') || null};
  }
  const {dates, languages, types, humans} = {...NO_LIMITS, ...document.limits};
  return {
    ...document,
    ...shared,
    concepts: document.concepts.map((concept) => ({
      ...concept,
      name: strip(concept.name),
      element: concept.element ?? null,
      terms: concept.terms.map(termToSave),
    })),
    limits: {
      dates: dates ? reasoned({...dates, from_date: dates.from_date ?? null, to_date: dates.to_date ?? null}) : null,
      languages: reasoned(languages),
      types: reasoned(types),
      humans: reasoned(humans),
    },
  };
}

/** With a review the document is version 2; without one it is version 1 and has no key for it. */
export function withPeerReview<D extends StrategyDocument>(document: D, review: PeerReview | null): D {
  if (review) return {...document, version: 2, peer_review: review};
  const without: D = {...document, version: 1};
  delete without.peer_review;
  return without;
}

/** The protocol's document in the place of the current one, whose known articles stay, and its peer review if it has one. */
export function inPlaceOf(current: StrategyDocument | null, frozen: StrategyDocument): StrategyDocument {
  if (!current) return frozen;
  return withPeerReview({...frozen, known_articles: current.known_articles}, current.peer_review ?? frozen.peer_review ?? null);
}

/** Whether the server would store the two the same; the order of keys does not count. */
export function sameDocument(a: StrategyDocument, b: StrategyDocument): boolean {
  return hashKey([documentToSave(a)]) === hashKey([documentToSave(b)]);
}

/** The ids of its concepts that have a term, in order: those of its query. */
export const conceptsWithTerm = (document: StrategyDocument | null): string[] =>
  document?.mode === 'blocks'
    ? document.concepts.filter((concept) => concept.terms.length > 0).map((concept) => concept.id)
    : [];

/** From three concepts on, the query without one says more than the others alone; the server counts it from there. */
export const canCompare = (document: StrategyDocument | null): boolean => conceptsWithTerm(document).length >= 3;

/** What PubMed is asked about a concept: its own terms, or all the query but them. Names and reasons are no part of it. */
function askedOf(document: StrategyDocument, id: string) {
  const stored = documentToSave(document);
  if (stored.mode !== 'blocks') return null;
  const others = stored.concepts.filter((concept) => concept.id !== id && concept.terms.length > 0);
  const limits = Object.entries(stored.limits ?? {}).map(([kind, limit]) => [kind, limit && {...limit, reason: ''}]);
  return {
    alone: stored.concepts.find((concept) => concept.id === id)?.terms ?? [],
    without: [others.map((concept) => concept.terms), limits],
  };
}

/** Which figures of a concept are about the one document as about the other. */
export function sameFigures(a: StrategyDocument, b: StrategyDocument, id: string): {count: boolean; without: boolean} {
  const [one, other] = [askedOf(a, id), askedOf(b, id)];
  return {
    count: hashKey([one?.alone]) === hashKey([other?.alone]),
    without: hashKey([one?.without]) === hashKey([other?.without]),
  };
}

/** Whether there is anything to search PubMed for. */
export const hasQuery = (document: StrategyDocument | null): boolean =>
  document?.mode === 'blocks'
    ? document.concepts.some((concept) => concept.terms.length > 0)
    : Boolean(document?.query_text.trim());

/** The bounds of `BlocksStrategy` and `Concept`. */
export const MAX_CONCEPTS = 10;
export const MAX_TERMS = 100;
/** `Label` and `TermText`, counted in code points as the server does. */
const MAX_TEXT_LENGTH = 200;
const tooLong = (text: string) => [...text].length > MAX_TEXT_LENGTH;

/** What a one-line box takes: no control character or line separator, which the server refuses. */
export const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ');

export function nameProblem(name: string): 'empty' | 'long' | null {
  if (!name.trim()) return 'empty';
  return tooLong(name.trim()) ? 'long' : null;
}

/** The rule of `NearbyTerm`: two words or more, each with a letter or digit, and no `*`. */
export function canBeNearby(text: string): boolean {
  return !text.includes('*') && text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length >= 2;
}

const PROBLEM_COPY = {
  empty: 'termEmpty',
  long: 'termLong',
  characters: 'termCharacters',
} as const;
type TermProblem = keyof typeof PROBLEM_COPY;

/** What the person reads under the box of a refused term. */
export const termProblemMessage = (problem: TermProblem): string => t('strategy', PROBLEM_COPY[problem]);

export function termProblem(text: string): TermProblem | null {
  const term = collapse(text);
  if (/["[\]]/.test(term)) return 'characters';
  if (!/[\p{L}\p{N}]/u.test(term)) return 'empty';
  return tooLong(term) ? 'long' : null;
}

/** A heading is its descriptor, with or without the narrower ones; a text has no case in PubMed. */
export function sameTerm(a: Term, b: Term): boolean {
  if (a.kind === 'mesh') return b.kind === 'mesh' && a.descriptor === b.descriptor;
  return a.kind === b.kind && collapse(a.text).toLowerCase() === collapse(b.text).toLowerCase();
}

/** Whether the concept already has this term, or the same text matched the other way. */
export function hasTerm(concept: Concept, term: Term): boolean {
  if (term.kind === 'mesh') return concept.terms.some((other) => sameTerm(other, term));
  return (['word', 'nearby'] as const).some((kind) =>
    concept.terms.some((other) => sameTerm(other, {kind, text: term.text})),
  );
}

const newConcept = (name: string, element: Concept['element']): Concept => ({
  id: crypto.randomUUID(),
  name,
  element,
  terms: [],
});

const numbered = (n: number) => fill(t('strategy', 'numberedConcept'), {n});

/* Each edit answers the document it was given when it changes nothing. */

export function addConcept(document: BlocksStrategy, proposal: ConceptProposal | null): BlocksStrategy {
  if (document.concepts.length >= MAX_CONCEPTS) return document;
  // The number of its place, as its header has it.
  let n = document.concepts.length + 1;
  while (document.concepts.some((concept) => concept.name.trim() === numbered(n))) n += 1;
  const added = newConcept(proposal?.name ?? numbered(n), proposal?.element ?? null);
  return {...document, concepts: [...document.concepts, added]};
}

export function removeConcept(document: BlocksStrategy, id: string): BlocksStrategy {
  const concepts = document.concepts.filter((concept) => concept.id !== id);
  return concepts.length === document.concepts.length ? document : {...document, concepts};
}

/**
 * Puts a removed concept back: before the first of those that followed it and is
 * still there, else at the place it had.
 */
export function restoreConcept(
  document: BlocksStrategy,
  concept: Concept,
  index: number,
  followers: string[],
): BlocksStrategy {
  const {concepts} = document;
  if (concepts.length >= MAX_CONCEPTS || concepts.some((other) => other.id === concept.id)) return document;
  const next = concepts.findIndex((other) => followers.includes(other.id));
  const at = next >= 0 ? next : index;
  return {...document, concepts: [...concepts.slice(0, at), concept, ...concepts.slice(at)]};
}

function changeConcept(document: BlocksStrategy, id: string, change: (concept: Concept) => Concept): BlocksStrategy {
  let changed = false;
  const concepts = document.concepts.map((concept) => {
    if (concept.id !== id) return concept;
    const next = change(concept);
    changed = next !== concept;
    return next;
  });
  return changed ? {...document, concepts} : document;
}

export function renameConcept(document: BlocksStrategy, id: string, name: string): BlocksStrategy {
  return changeConcept(document, id, (concept) => (concept.name === name ? concept : {...concept, name}));
}

export function addTerm(document: BlocksStrategy, conceptId: string, term: Term): BlocksStrategy {
  return changeConcept(document, conceptId, (concept) =>
    concept.terms.length >= MAX_TERMS || concept.terms.some((other) => sameTerm(other, term))
      ? concept
      : {...concept, terms: [...concept.terms, term]},
  );
}

export function removeTerm(document: BlocksStrategy, conceptId: string, index: number): BlocksStrategy {
  return changeConcept(document, conceptId, (concept) => ({
    ...concept,
    terms: concept.terms.filter((_, i) => i !== index),
  }));
}

export function replaceTerm(document: BlocksStrategy, conceptId: string, index: number, term: Term): BlocksStrategy {
  return changeConcept(document, conceptId, (concept) => ({
    ...concept,
    // With the new one already there, the changed one goes and that one stays.
    terms: concept.terms.some((other, i) => i !== index && sameTerm(other, term))
      ? concept.terms.filter((_, i) => i !== index)
      : concept.terms.map((other, i) => (i === index ? term : other)),
  }));
}

/** The parts of the question that were chosen, as concepts; one to name when there is none. */
export function newBlocksStrategy(chosen: Pick<ConceptProposal, 'name' | 'element'>[]): BlocksStrategy {
  const concepts = chosen.length ? chosen : [{name: numbered(1), element: null}];
  return {
    version: 1,
    mode: 'blocks',
    concepts: concepts.map(({name, element}) => newConcept(name, element)),
    limits: NO_LIMITS,
    known_articles: [],
    reused: [],
  };
}
