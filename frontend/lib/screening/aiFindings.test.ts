import {describe, expect, it} from 'vitest';

import {assignmentFor, row} from '@/components/screening/__tests__/screening.fixtures';
import {foundCriteria} from '@/lib/screening/aiFindings';
import type {ScreeningAiFindingsRead} from '@/services/screeningAiService';

type Quote = ScreeningAiFindingsRead['findings'][number]['quotes'][number];
const placeIn = (abstract: string | null, quote: Quote) =>
  foundCriteria(
    [{kind: 'inclusion', text: 'Adults', verdict: 'met', speaks_against: false, quotes: [quote]}],
    {...assignmentFor(row()).article, abstract},
  )[0].quotes[0].place;

describe('foundCriteria', () => {
  it('gives a quote its place in the text', () => {
    expect(placeIn('Few adults.', {source: 'abstract', text: 'adults', start: 4, end: 10})).toEqual({
      source: 'abstract', start: 4, end: 10,
    });
  });

  it('takes the places as the server counts them, in UTF-16, after a character outside the first plane', () => {
    expect(placeIn('𝛽 adults.', {source: 'abstract', text: 'adults', start: 3, end: 9})).toEqual({
      source: 'abstract', start: 3, end: 9,
    });
  });

  it.each([
    ['the text changed', 'New adults.', {source: 'abstract', text: 'adults', start: 0, end: 6}],
    ['the abstract is gone', null, {source: 'abstract', text: 'adults', start: 0, end: 6}],
    ['it is a line of the details', 'adults', {source: 'article_type', text: 'adults', start: null, end: null}],
  ] as const)('gives none where %s', (_, abstract, quote) => {
    expect(placeIn(abstract, quote)).toBeNull();
  });
});
