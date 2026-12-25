/**
 * The strategy document as the browser handles it. `documentToSave` writes the
 * form the server stores (`backend/app/schemas/search_strategy.py`), so a
 * document it sends back can be told from somebody else's.
 */
import {hashKey} from '@tanstack/react-query';

import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

export type StrategyDocument = components['schemas']['StrategyRead']['document'];
export type BlocksStrategy = components['schemas']['BlocksStrategy'];
export type TextStrategy = components['schemas']['TextStrategy'];
type Term = components['schemas']['Concept']['terms'][number];
type ConceptProposal = components['schemas']['ConceptProposal'];

const NO_LIMITS = {dates: null, languages: null, types: null, humans: null};

/** In a term or heading a run of spaces is one; everywhere else only the ends are trimmed. */
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

const termToSave = (term: Term): Term =>
  term.kind === 'mesh'
    ? {...term, heading: collapse(term.heading), narrower: term.narrower ?? true}
    : {...term, text: collapse(term.text)};

const reasoned = <T extends {reason: string}>(limit: T | null | undefined) =>
  limit ? {...limit, reason: limit.reason.trim()} : null;

export function documentToSave(document: StrategyDocument): StrategyDocument {
  const shared = {
    known_articles: document.known_articles.map((article) =>
      article.kind === 'doi' ? {...article, value: article.value.toLowerCase()} : article,
    ),
    reused: document.reused.map((source) => ({
      ...source,
      note: source.note.trim(),
      reference: source.reference.trim(),
    })),
  };
  if (document.mode === 'text') {
    return {...document, ...shared, limits_note: document.limits_note?.trim() || null};
  }
  const {dates, languages, types, humans} = {...NO_LIMITS, ...document.limits};
  return {
    ...document,
    ...shared,
    concepts: document.concepts.map((concept) => ({
      ...concept,
      name: concept.name.trim(),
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

/** Whether the server would store the two the same; the order of keys does not count. */
export function sameDocument(a: StrategyDocument, b: StrategyDocument): boolean {
  return hashKey([documentToSave(a)]) === hashKey([documentToSave(b)]);
}

/** *Build a search*: the concepts the protocol suggests, or one to name when it has none. */
export function newBlocksStrategy(proposals: ConceptProposal[]): BlocksStrategy {
  const concepts = proposals.length
    ? proposals.filter((proposal) => proposal.suggested).map(({name, element}) => ({name, element}))
    : [{name: t('strategy', 'firstConcept'), element: null}];
  return {
    version: 1,
    mode: 'blocks',
    concepts: concepts.map((concept) => ({...concept, id: crypto.randomUUID(), terms: []})),
    limits: NO_LIMITS,
    known_articles: [],
    reused: [],
  };
}
