import {describe, expect, it} from 'vitest';

import type {Piece} from '@/lib/search/conceptWords';
import {queryParts} from '@/lib/search/queryParts';
import type {BlocksStrategy, Concept, StrategyDocument, Term} from '@/lib/search/strategyDocument';

const word = (text: string): Term => ({kind: 'word', text});
const mesh = (narrower = true): Term => ({kind: 'mesh', heading: 'Heart Failure', descriptor: 'D006333', narrower});
const concept = (id: string, ...terms: Term[]): Concept => ({id, name: 'A concept', element: null, terms});
const blocks = (concepts: Concept[], limits: BlocksStrategy['limits'] = {}): StrategyDocument => ({
  version: 1,
  mode: 'blocks',
  concepts,
  limits,
  known_articles: [],
  reused: [],
});

const SEPSIS = concept('s', word('sepsis'));
const BOTH = [concept('h', mesh(), word('heart failure')), SEPSIS];
const DATES = {reason: 'why', from_date: '2010-01-01', to_date: '2020-12-31'};
const LANGUAGES = {reason: 'why', languages: ['english', 'portuguese']};
const TYPES = {reason: 'why', types: ['Randomized Controlled Trial', 'Review']};
const HUMANS = {reason: 'why'};
const ALL = {dates: DATES, languages: LANGUAGES, types: TYPES, humans: HUMANS} as BlocksStrategy['limits'];

const EVERYTHING =
  '((("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])) AND 2010/01/01:2020/12/31[dp] AND (english[la] OR portuguese[la]) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])) NOT ("Animals"[mh] NOT "Humans"[mh])';

/** The concepts of the pieces, as `[id, text]`. */
const conceptsOf = (pieces: Piece[] | null) =>
  pieces?.flatMap(({conceptId, text}) => (conceptId === null ? [] : [[conceptId, text]]));

/**
 * The literals of `backend/tests/unit/test_pubmed_renderer.py`, copied. One it prints for a term
 * alone stands here in the brackets of its concept.
 */
const GOLDENS: [string, StrategyDocument, string, string[]][] = [
  [
    'two concepts',
    blocks(BOTH),
    '("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])',
    ['h', 's'],
  ],
  ['mesh not narrower', blocks([concept('s', mesh(false))]), '("Heart Failure"[mh:noexp])', ['s']],
  ['nearby', blocks([concept('s', {kind: 'nearby', text: 'heart failure'})]), '("heart failure"[tiab:~0])', ['s']],
  ['wildcard', blocks([concept('s', word('cardi*'))]), '(cardi*[tiab])', ['s']],
  ['wildcard with a hyphen', blocks([concept('s', word('covid-19*'))]), '(covid-19*[tiab])', ['s']],
  ['wildcard phrase', blocks([concept('s', word('heart fail*'))]), '("heart fail*"[tiab])', ['s']],
  ['wildcard with a slash', blocks([concept('s', word('a/b*'))]), '("a/b*"[tiab])', ['s']],
  ['operator', blocks([concept('s', word('OR'))]), '("OR"[tiab])', ['s']],
  [
    'a repeated term is printed once',
    blocks([concept('s', word('sepsis'), word('shock'), word('sepsis'))]),
    '("sepsis"[tiab] OR "shock"[tiab])',
    ['s'],
  ],
  [
    'an empty concept between two',
    blocks([BOTH[0], concept('e'), SEPSIS]),
    '("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])',
    ['h', 's'],
  ],
  [
    'dates from',
    blocks([SEPSIS], {dates: {reason: 'why', from_date: '2010-01-01'}}),
    '(("sepsis"[tiab])) AND 2010/01/01:3000[dp]',
    ['s'],
  ],
  [
    'dates to',
    blocks([SEPSIS], {dates: {reason: 'why', to_date: '2020-12-31'}}),
    '(("sepsis"[tiab])) AND 1800:2020/12/31[dp]',
    ['s'],
  ],
  [
    'languages',
    blocks([SEPSIS], {languages: LANGUAGES} as BlocksStrategy['limits']),
    '(("sepsis"[tiab])) AND (english[la] OR portuguese[la])',
    ['s'],
  ],
  [
    'types',
    blocks([SEPSIS], {types: TYPES} as BlocksStrategy['limits']),
    '(("sepsis"[tiab])) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])',
    ['s'],
  ],
  [
    'humans alone',
    blocks([SEPSIS], {humans: HUMANS}),
    '(("sepsis"[tiab])) NOT ("Animals"[mh] NOT "Humans"[mh])',
    ['s'],
  ],
  ['everything', blocks(BOTH, ALL), EVERYTHING, ['h', 's']],
];

describe('the query cut at its concepts', () => {
  it.each(GOLDENS)('each golden query of the server is cut and joins to itself: %s', (_name, document, text, ids) => {
    const pieces = queryParts(document, text);
    expect(pieces?.map((piece) => piece.text).join('')).toBe(text);
    expect(conceptsOf(pieces)?.map(([id]) => id)).toEqual(ids);
  });

  it('the parts are the concepts', () => {
    expect(queryParts(blocks(BOTH, ALL), EVERYTHING)).toEqual([
      {text: '((', conceptId: null},
      {text: '("Heart Failure"[mh] OR "heart failure"[tiab])', conceptId: 'h'},
      {text: ' AND ', conceptId: null},
      {text: '("sepsis"[tiab])', conceptId: 's'},
      {
        text: ') AND 2010/01/01:2020/12/31[dp] AND (english[la] OR portuguese[la]) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])) NOT ("Animals"[mh] NOT "Humans"[mh])',
        conceptId: null,
      },
    ]);
  });

  it.each<[string, StrategyDocument, string]>([
    ['a space more', blocks(BOTH), '("Heart Failure"[mh] OR  "heart failure"[tiab]) AND ("sepsis"[tiab])'],
    ['a space at the end', blocks([SEPSIS]), '("sepsis"[tiab]) '],
    ['another order', blocks(BOTH), '("sepsis"[tiab]) AND ("Heart Failure"[mh] OR "heart failure"[tiab])'],
    ['a term missing', blocks(BOTH), '("Heart Failure"[mh]) AND ("sepsis"[tiab])'],
    ['text after the concepts without a limit', blocks([SEPSIS]), '("sepsis"[tiab]) AND 2010/01/01:3000[dp]'],
    ['a limit that the document lacks', blocks([SEPSIS]), '(("sepsis"[tiab])) AND 2010/01/01:3000[dp]'],
    [
      'null limits are none',
      blocks([SEPSIS], {dates: null, languages: null, types: null, humans: null}),
      '(("sepsis"[tiab])) AND 2010/01/01:3000[dp]',
    ],
    ['a limit that the text lacks', blocks([SEPSIS], {humans: HUMANS}), '("sepsis"[tiab])'],
    ['humans in the text alone', blocks(BOTH, {dates: DATES}), EVERYTHING],
    ['another end after two brackets', blocks(BOTH, ALL), `${EVERYTHING} `],
    ['three brackets', blocks(BOTH, ALL), `(${EVERYTHING}`],
    ['no concept with terms', blocks([concept('e')]), ''],
  ])('one character off is plain: %s', (_name, document, text) => {
    expect(queryParts(document, text)).toBeNull();
  });

  it('a term that holds the text of another concept', () => {
    const document = blocks([concept('1', word('a) AND (b')), concept('2', word('b'))]);
    expect(conceptsOf(queryParts(document, '("a) AND (b"[tiab]) AND ("b"[tiab])'))).toEqual([
      ['1', '("a) AND (b"[tiab])'],
      ['2', '("b"[tiab])'],
    ]);
  });

  it('a text strategy is plain', () => {
    const query_text = '  sepsis[tiab]\nOR "shock"  ';
    const document: StrategyDocument = {version: 1, mode: 'text', query_text, known_articles: [], reused: []};
    expect(queryParts(document, query_text)).toBeNull();
  });
});
