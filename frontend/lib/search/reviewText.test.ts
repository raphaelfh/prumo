import {describe, expect, it} from 'vitest';

import {reviewText} from '@/lib/search/reviewText';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

const blocks = (over: object = {}) =>
  ({version: 1, mode: 'blocks', concepts: [], known_articles: [], reused: [], ...over}) as unknown as StrategyDocument;

const concept = (name: string, ...terms: object[]) => ({id: name, name, element: null, terms});
const ASTHMA = {kind: 'mesh', heading: 'Asthma', descriptor: 'D001249', narrower: true};

describe('reviewText', () => {
  it('writes a full strategy', () => {
    const document = blocks({
      concepts: [
        concept('Population', {kind: 'word', text: 'asthma'}, {kind: 'nearby', text: 'heart attack'}, ASTHMA),
        concept('Drug', {...ASTHMA, heading: 'Steroids', narrower: false}),
        concept('Outcome'),
      ],
      limits: {
        dates: {from_date: '2010-01-01', to_date: '2020-12-31', reason: 'New drug'},
        languages: {languages: ['english', 'french'], reason: 'We read these'},
        types: {types: ['Review', 'Guideline'], reason: 'Overview'},
        humans: {reason: 'People only'},
      },
      reused: [
        {kind: 'filter', note: 'The trial terms', reference: 'Cochrane Handbook 6.5'},
        {kind: 'strategy', note: 'Outcomes', reference: 'Doe 2020'},
      ],
    });
    expect(reviewText(document, '"asthma"[tiab]')).toBe(`PubMed query
"asthma"[tiab]

Concepts
1. Population: asthma; heart attack (nearby words); Asthma (MeSH, with narrower headings)
2. Drug: Steroids (MeSH)
3. Outcome: Not used in the query

Limits
Publication dates: From 2010-01-01 To 2020-12-31. Reason: New drug
Language: English, French. Reason: We read these
Publication type: Review, Guideline. Reason: Overview
Humans. Reason: People only

Reused strategies and filters
Published filter: The trial terms
Reference: Cochrane Handbook 6.5
Search from another review: Outcomes
Reference: Doe 2020`);
  });

  it('leaves an empty block out', () => {
    const query = 'PubMed query\nq';
    const concepts = [concept('P', {kind: 'word', text: 'a'})];
    const limits = {humans: {reason: 'r'}};
    const reused = [{kind: 'filter', note: 'n', reference: 'd'}];
    const conceptsText = 'Concepts\n1. P: a';
    const limitsText = 'Limits\nHumans. Reason: r';
    const reusedText = 'Reused strategies and filters\nPublished filter: n\nReference: d';
    expect(reviewText(blocks(), 'q')).toBe(query);
    expect(reviewText(blocks({limits, reused}), 'q')).toBe([query, limitsText, reusedText].join('\n\n'));
    expect(reviewText(blocks({concepts, reused}), 'q')).toBe([query, conceptsText, reusedText].join('\n\n'));
    expect(reviewText(blocks({concepts, limits}), 'q')).toBe([query, conceptsText, limitsText].join('\n\n'));
    expect(reviewText(blocks({concepts}), '')).toBe(conceptsText);
  });

  it('a text strategy has its query, its limits note and its sources', () => {
    const document = {
      version: 1,
      mode: 'text',
      query_text: 'asthma\nAND 2020:2024[dp]',
      limits_note: 'Dates: new drug',
      known_articles: [],
      reused: [{kind: 'filter', note: 'n', reference: 'd'}],
    } as unknown as StrategyDocument;
    expect(reviewText(document, 'asthma\nAND 2020:2024[dp]')).toBe(
      'PubMed query\nasthma\nAND 2020:2024[dp]\n\nLimits\nDates: new drug\n\nReused strategies and filters\nPublished filter: n\nReference: d',
    );
    expect(reviewText({...document, limits_note: null, reused: []} as StrategyDocument, 'asthma')).toBe('PubMed query\nasthma');
  });

  it("a person's text comes out as it is", () => {
    const terms = [
      {kind: 'nearby', text: "a $& b $' {{term}}"},
      {...ASTHMA, heading: '$& {{term}}'},
    ];
    expect(reviewText(blocks({concepts: [concept('$& {{term}}', ...terms)]}), '$&')).toBe(
      "PubMed query\n$&\n\nConcepts\n1. $& {{term}}: a $& b $' {{term}} (nearby words); $& {{term}} (MeSH, with narrower headings)",
    );
  });
});
