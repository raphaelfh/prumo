/**
 * Which words of a title or an abstract are words of a concept's terms. It says only that the
 * words stand there, not why PubMed returned the record. No pattern is made of a person's text.
 */
import type {Concept, Term} from '@/lib/search/strategyDocument';

export interface Piece {
  text: string;
  conceptId: string | null;
}

const WORDS = /[\p{L}\p{N}\p{M}]+/gu;
/** As `WORDS`, with the `*` of a term kept inside its word. */
const TERM_WORDS = /[\p{L}\p{N}\p{M}*]+/gu;
/** What may stand between two words of a match: spaces, hyphens, slashes, commas, apostrophes, quotes. */
const JOINING = /[\s\-\u2010-\u2013/,'\u2018\u2019\u201a\u201b"\u201c-\u201f\u00ab\u00bb]+/gu;
/** The point of a decimal number, as "0.5" and "0·5" have it. */
const DECIMAL_POINT = /^[.\u00b7]$/u;
/** PubMed drops the `*` of a term with fewer characters than this before it. */
const MIN_STEM = 4;

interface TermWord {
  /** The fixed parts around each `*`, folded; one part: the whole word. */
  parts: string[];
  /** The other signs after it in the term, as the `+` of "CD4+ T": the same ones may follow it in the text. */
  signs: string;
}
interface CompiledTerm {
  /** The place of its concept. */
  concept: number;
  words: TermWord[];
  anyOrder: boolean;
}
interface TextWord {
  start: number;
  end: number;
  folded: string;
  /** The signs before the next word that do not join: with any, a match goes on only if its term has the same. */
  signs: string;
  /** A decimal point and more digits follow it: it is a part of a number. */
  cutNumber: boolean;
}

const signsIn = (between: string) => between.replace(JOINING, '');
const fold = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function compile(term: Term, concept: number): CompiledTerm | null {
  const text = term.kind === 'mesh' ? term.heading : term.text;
  const star = text.indexOf('*');
  if (star >= 0 && [...text.slice(0, star).normalize('NFC')].length < MIN_STEM) return null;
  const found = [...text.matchAll(TERM_WORDS)].filter(([word]) => fold(word).replaceAll('*', '') !== '');
  const words = found.map((match, n) => ({
    parts: fold(match[0]).split('*'),
    signs: signsIn(text.slice(match.index + match[0].length, found[n + 1]?.index)),
  }));
  if (words.length === 0) return null;
  // Signs before the word made up its four characters: the index has no place for it.
  if (words[0].parts.length > 1 && words[0].parts[0].length < MIN_STEM) return null;
  return {concept, words, anyOrder: term.kind === 'nearby'};
}

/** From left to right, each part after the one before it: no going back. */
function fits({parts}: TermWord, word: string): boolean {
  const first = parts[0];
  if (parts.length === 1) return word === first;
  const last = parts[parts.length - 1];
  if (!word.startsWith(first) || !word.endsWith(last)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = word.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return at + last.length <= word.length;
}

function cut(text: string): TextWord[] {
  const found = [...text.matchAll(WORDS)]
    .map((match) => ({start: match.index, end: match.index + match[0].length, folded: fold(match[0])}))
    .filter(({folded}) => folded !== '');
  return found.map((word, n) => {
    const between = text.slice(word.end, found[n + 1]?.start);
    const cutNumber =
      DECIMAL_POINT.test(between) && /\p{Nd}$/u.test(word.folded) && /^\p{Nd}/u.test(found[n + 1]?.folded ?? '');
    return {...word, signs: signsIn(between), cutNumber};
  });
}

/** Whether the words of the term are those of the text from `from` on. */
function matchesAt({words, anyOrder}: CompiledTerm, text: TextWord[], from: number): boolean {
  const end = from + words.length - 1;
  if (end >= text.length || text[end].cutNumber || text[from - 1]?.cutNumber) return false;
  const left = [...words];
  for (let n = 0; n < words.length; n += 1) {
    const {folded} = text[from + n];
    // What stands after the last word is not of the match.
    const signs = from + n === end ? '' : text[from + n].signs;
    let taken = 0;
    if (anyOrder) {
      // Of two equal words, the one with signs is kept for where the text has them.
      taken = left.findIndex((word) => word.signs === signs && fits(word, folded));
      if (taken < 0 && signs === '') taken = left.findIndex((word) => fits(word, folded));
      if (taken < 0) return false;
    } else if (!fits(words[n], folded) || (signs !== '' && words[n].signs !== signs)) {
      return false;
    }
    if (anyOrder) left.splice(taken, 1);
  }
  return true;
}

function push<T>(index: Map<string, T[]>, key: string, value: T) {
  const held = index.get(key);
  if (held) held.push(value);
  else index.set(key, [value]);
}

/** Compiles the terms once; the function it gives is pure. The joined `text` of the pieces is the input, character by character. */
export function wordFinder(concepts: readonly Concept[]): (text: string) => Piece[] {
  // By the word a match can start with, so that each word of a text looks up few terms.
  const byWord = new Map<string, CompiledTerm[]>();
  const byStem = new Map<string, CompiledTerm[]>();
  concepts.forEach((concept, place) => {
    for (const one of concept.terms) {
      const term = compile(one, place);
      if (!term) continue;
      const starts = term.anyOrder ? term.words : term.words.slice(0, 1);
      for (const word of new Set(starts.filter(({parts}) => parts.length === 1).map(({parts}) => parts[0]))) {
        push(byWord, word, term);
      }
      for (const stem of new Set(starts.filter(({parts}) => parts.length > 1).map(({parts}) => parts[0].slice(0, MIN_STEM)))) {
        push(byStem, stem, term);
      }
    }
  });

  return (text) => {
    if (text === '') return [];
    const words = cut(text);
    /** The first concept with a match over the word, and over the word and the next one. */
    const owner = words.map(() => Infinity);
    const joined = words.map(() => Infinity);
    words.forEach(({folded}, from) => {
      for (const terms of [byWord.get(folded), byStem.get(folded.slice(0, MIN_STEM))]) {
        for (const term of terms ?? []) {
          if (!matchesAt(term, words, from)) continue;
          const last = from + term.words.length - 1;
          for (let n = from; n <= last; n += 1) {
            owner[n] = Math.min(owner[n], term.concept);
            if (n < last) joined[n] = Math.min(joined[n], term.concept);
          }
        }
      }
    });

    const pieces: Piece[] = [];
    let at = 0;
    for (let n = 0; n < words.length; n += 1) {
      if (owner[n] === Infinity) continue;
      const {start} = words[n];
      while (n + 1 < words.length && owner[n + 1] === owner[n] && joined[n] === owner[n]) n += 1;
      if (start > at) pieces.push({text: text.slice(at, start), conceptId: null});
      at = words[n].end;
      pieces.push({text: text.slice(start, at), conceptId: concepts[owner[n]].id});
    }
    if (at < text.length) pieces.push({text: text.slice(at), conceptId: null});
    return pieces;
  };
}
