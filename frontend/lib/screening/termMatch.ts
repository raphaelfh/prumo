/**
 * Finds key terms in a text: the twin of `backend/app/services/screening_term_match.py`.
 *
 * This side marks, that side counts, and `backend/tests/fixtures/screening_term_cases.json`
 * holds both to the same rule: change one side only and the other one's test fails. No
 * language is known, so the rules are small and closed: whole words, folded, with one
 * spelling and a light plural on the last word, and between them the punctuation of the
 * term, no more and no less.
 */
import {COMBINING, foldChar} from '@/lib/text/fold';

const MAX_TERM_CHARS = 80;
const MAX_TERM_WORDS = 8;

export interface FoundTerm {
  /** Offsets into the text as it was given. */
  start: number;
  end: number;
  term: string;
  /** Every term that fits this very place, `term` first. */
  fits: string[];
  /** The terms that the text has here without a mark, each once: they share letters with this one. */
  covers: string[];
}

type Kind = 'run' | 'solo' | 'mark' | 'join' | 'other';

interface Word {
  cased: string;
  /** A letter of a script written without spaces. */
  solo: boolean;
  /** Between it and the word before, without what only joins: "" for a space or a dash. */
  punctuation: string;
  /** Nothing at all stands before it. */
  touches: boolean;
  /** It goes on with the number of the word before: the "5" of "2.5", the "000" of "1,000". */
  inNumber: boolean;
  start: number;
  end: number;
}

interface Term {
  term: string;
  lower: string[];
  /** Before each word; that of the first counts for nothing. */
  punctuation: string[];
  /** No new paragraph between its words. */
  isOneText: boolean;
  /** An abbreviation, which only capitals match. */
  capitals: string | null;
  /** Too short for a plural. */
  exact: boolean;
}

/** Zero-width and direction characters: unseen in the text, never part of a word. */
const UNSEEN = /\p{Cf}/u;
const NEW_PARAGRAPH = /[\n\r\u2028\u2029]/;
/** Spaces and control characters, dashes, the minus sign and the apostrophes. */
const JOIN = /[ \p{Cc}\p{Pd}\u2212'\u2018\u2019\uff07]/u;
const NUMBER = /\p{N}/u;
/** What stands inside one number. */
const IN_NUMBER = /^[.,\u00b7]$/;
/**
 * Scripts where each letter is one word: Thai, Lao, Burmese, Khmer, Han, Hiragana and
 * Katakana. The ranges are those of the server, which has no table of scripts.
 */
const NO_SPACES =
  /[\u0e01-\u0edf\u1000-\u109f\u1780-\u17ff\u2e80-\u2fdf\u3005-\u3007\u3021-\u3029\u3038-\u303b\u3041-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\ua9e0-\ua9ff\uaa60-\uaa7f\uf900-\ufaff\uff66-\uff9f\u{20000}-\u{323af}]/u;

const IRREGULAR = new Map([
  ['women', 'woman'],
  ['men', 'man'],
  ['children', 'child'],
  ['mice', 'mouse'],
  ['feet', 'foot'],
  ['teeth', 'tooth'],
  ['analyses', 'analysis'],
  ['diagnoses', 'diagnosis'],
  ['metastases', 'metastasis'],
  ['criteria', 'criterion'],
]);

function kindOf(ch: string): Kind {
  if (/\p{M}/u.test(ch)) return 'mark';
  if (/\p{L}/u.test(ch)) return NO_SPACES.test(ch) ? 'solo' : 'run';
  if (/\p{N}/u.test(ch)) return 'run';
  return JOIN.test(ch) ? 'join' : 'other';
}

/** The folded characters of `ch` with what each is; empty when it is dropped. */
function readChar(ch: string): [string, Kind][] {
  if (UNSEEN.test(ch) || COMBINING.test(ch)) return [];
  if (NEW_PARAGRAPH.test(ch)) return [['\n', 'other']];
  return [...foldChar(ch)].map((folded) => [folded, kindOf(folded)]);
}

function split(text: string): Word[] {
  const read = new Map<string, [string, Kind][]>();
  const words: Word[] = [];
  let punctuation = '';
  let isJoined = false; // a space or a dash stands there too
  let inside = false; // the character before belongs to the last word
  let before = ''; // the last character of the last word
  let at = 0;
  for (const ch of text) {
    const start = at;
    at += ch.length;
    if (COMBINING.test(ch)) {
      if (inside) words[words.length - 1].end = at;
      continue;
    }
    let folds = read.get(ch);
    if (!folds) read.set(ch, (folds = readChar(ch)));
    for (const [folded, kind] of folds) {
      // A mark without its letter, as the one that colours a sign, is no word.
      if (kind === 'join' || kind === 'other' || (kind === 'mark' && !inside)) {
        if (kind === 'join') isJoined = true;
        else punctuation += folded;
        inside = false;
        continue;
      }
      const last = words[words.length - 1];
      if (inside && (kind === 'mark' || (kind === 'run' && !last.solo))) {
        last.cased += folded;
        last.end = at;
      } else {
        const touches = !isJoined && punctuation === '';
        // "2.5" is one number and "2. 5" two: only between numbers the space counts.
        const isBetweenNumbers = punctuation !== '' && NUMBER.test(before) && NUMBER.test(folded);
        if (isJoined && isBetweenNumbers) punctuation += ' ';
        const inNumber = isBetweenNumbers && IN_NUMBER.test(punctuation);
        words.push({cased: folded, solo: kind === 'solo', punctuation, touches, inNumber, start, end: at});
        punctuation = '';
        isJoined = false;
        inside = true;
      }
      before = folded;
    }
  }
  return words;
}

const sizeOf = (word: string) => [...word].length;

/** The one spelling of a folded word: British and American forms give the same text. */
function spelled(word: string): string {
  const size = sizeOf(word);
  if (size < 5) return word;
  let out = word.replace(/[ao]e/g, 'e');
  if (size >= 6) out = out.replace(/our(?=(?:s|al|ed)?$)/, 'or');
  return out
    .replace(/is(?=(?:e|ed|es|er|ers|ing|ation|ations)$)/, 'iz')
    .replace(/ys(?=(?:e|ed|es|er|ers|ing)$)/, 'yz');
}

/** What `word` may be the plural of, in the one spelling. */
function singulars(word: string): string[] {
  const size = sizeOf(word);
  const found: string[] = [];
  const irregular = IRREGULAR.get(word);
  if (irregular) found.push(irregular);
  if (size >= 4 && /s$/.test(word) && !/(?:ss|us|is)$/.test(word)) found.push(word.slice(0, -1));
  if ((size >= 6 && /(?:s|x|ch|sh)es$/.test(word)) || (size >= 7 && /[rn]es$/.test(word))) {
    found.push(word.slice(0, -2));
  }
  if (size >= 5 && /ies$/.test(word)) found.push(`${word.slice(0, -3)}y`);
  return found.map(spelled);
}

interface Forms {
  own: string;
  singular: string[];
}

const formsOf = (word: string): Forms => ({own: spelled(word), singular: singulars(word)});

const same = (one: Forms, other: Forms, plural: boolean) =>
  one.own === other.own ||
  (plural && (other.singular.includes(one.own) || one.singular.includes(other.own)));

function parse(term: string): Term {
  const words = split(term);
  const only = words.length === 1 ? words[0].cased : '';
  return {
    term,
    lower: words.map((word) => word.cased.toLowerCase()),
    punctuation: words.map((word) => word.punctuation),
    isOneText: !words.slice(1).some(({punctuation}) => NEW_PARAGRAPH.test(punctuation)),
    // 2 to 5 capitals or digits, one capital at least.
    capitals: /^[\p{Lu}\p{N}]{2,5}$/u.test(only) && /\p{Lu}/u.test(only) ? only : null,
    exact: sizeOf(words.map((word) => word.cased).join('')) <= 3,
  };
}

/** What makes two typed terms the same term: its words, with a space where no punctuation
 * stands between two. An abbreviation keeps its capitals. */
export function termKey(term: string): string {
  const {capitals, lower, punctuation} = parse(term);
  return capitals ?? lower.map((word, at) => (at === 0 ? word : (punctuation[at] || ' ') + word)).join('');
}

/** 2 to 80 characters, 1 to 8 words and one paragraph: what is outside can never be marked, or
 * is no term. A run of letters without spaces is one word. */
export function fitsLimits(term: string): boolean {
  const words = split(term);
  const count = words.filter(
    (word, at) => !(word.solo && word.touches && at > 0 && words[at - 1].solo),
  ).length;
  const size = sizeOf(term);
  return size >= 2 && size <= MAX_TERM_CHARS && count >= 1 && count <= MAX_TERM_WORDS && parse(term).isOneText;
}

/** The part of `text` from `start` to `end`, wider where it cuts a word or a number: a part of
 * one marks nothing. */
export function wholeWords(text: string, start: number, end: number): string {
  const words = split(text);
  let first = words.findIndex((word) => word.start < end && word.end > start);
  if (first < 0) return text.slice(start, end);
  let last = first;
  while (words[last + 1]?.start < end) last += 1;
  while (words[first].inNumber) first -= 1;
  while (words[last + 1]?.inNumber) last += 1;
  return text.slice(Math.min(start, words[first].start), Math.max(end, words[last].end));
}

/** Whether two paragraphs meet in `text`: no term reaches over that. */
export const hasNewParagraph = (text: string) => NEW_PARAGRAPH.test(text);

/** Every place that is marked, in the order of the text. No letter has two marks: the
 * longest match wins, then the one that starts first, then the first in `terms`. */
export function findTerms(text: string, terms: readonly string[]): FoundTerm[] {
  const words = split(text);
  const known = new Map<string, Forms>();
  const forms = (word: string): Forms => {
    let found = known.get(word);
    if (!found) known.set(word, (found = formsOf(word)));
    return found;
  };

  // Terms by the forms of their first word, so a word of the text costs one look at the map.
  const byForm = new Map<string, Set<number>>();
  const byCapitals = new Map<string, number>();
  const parsed = [...new Set(terms)].map(parse);
  parsed.forEach(({capitals, lower, isOneText}, at) => {
    if (capitals !== null) byCapitals.set(capitals, at);
    else if (lower.length > 0 && isOneText) {
      const {own, singular} = forms(lower[0]);
      for (const form of [own, ...singular]) {
        const there = byForm.get(form);
        if (there) there.add(at);
        else byForm.set(form, new Set([at]));
      }
    }
  });

  const lower = words.map((word) => word.cased.toLowerCase());
  const holds = ({lower: wanted, punctuation, exact}: Term, from: number) =>
    from + wanted.length <= words.length &&
    wanted.every((word, place) => {
      const at = from + place;
      if (place > 0 && words[at].punctuation !== punctuation[place]) return false;
      if (exact) return lower[at] === word;
      return same(forms(lower[at]), forms(word), place === wanted.length - 1);
    });

  const matches: (Omit<FoundTerm, 'fits' | 'covers'> & {order: number})[] = [];
  words.forEach((word, from) => {
    // The end of "2.5 mg" is no "5 mg", and the start of "30.5" no "30".
    if (word.inNumber) return;
    const add = (order: number, size: number) => {
      if (words[from + size]?.inNumber) return;
      matches.push({
        start: word.start,
        end: words[from + size - 1].end,
        term: parsed[order].term,
        order,
      });
    };
    for (const cased of [word.cased, word.cased.replace(/s$/, '')]) {
      const order = byCapitals.get(cased);
      if (order !== undefined) {
        add(order, 1);
        break;
      }
    }
    const {own, singular} = forms(lower[from]);
    const candidates = new Set([own, ...singular].flatMap((form) => [...(byForm.get(form) ?? [])]));
    for (const order of candidates) {
      if (holds(parsed[order], from)) add(order, parsed[order].lower.length);
    }
  });

  matches.sort(
    (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start || a.order - b.order,
  );
  const owner: (FoundTerm | undefined)[] = new Array(text.length);
  const found: FoundTerm[] = [];
  for (const {start, end, term} of matches) {
    // Every match so far is as long or longer, so an overlap covers one of the two ends.
    const over = owner[start] ?? owner[end - 1];
    if (over) {
      if (over.start === start && over.end === end) over.fits.push(term);
      else if (!over.covers.includes(term)) over.covers.push(term);
      continue;
    }
    const mark = {start, end, term, fits: [term], covers: []};
    owner.fill(mark, start, end);
    found.push(mark);
  }
  return found.sort((a, b) => a.start - b.start);
}
