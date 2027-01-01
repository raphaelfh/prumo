import {describe, expect, it} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {
  checkFailureMessage,
  isAnswerLost,
  isRandomTooLarge,
  plannedRunMessage,
  registerErrorMessage,
  runErrorMessage,
  searchErrorMessage,
} from '@/lib/search/searchErrors';

const error = (code: string, status: number, details?: Record<string, unknown>) =>
  new ApiError(code, 'The server sentence', status, undefined, details);

describe('isAnswerLost', () => {
  it.each([
    ['NETWORK_ERROR', 0],
    ['TIMEOUT', 408],
    ['UNKNOWN_ERROR', 500],
    ['INTERNAL_ERROR', 500],
    ['UNKNOWN_ERROR', 504],
  ])('%s %i is lost', (code, status) => {
    expect(isAnswerLost(error(code, status))).toBe(true);
    expect(searchErrorMessage(error(code, status))).toMatch(/^No answer came back/);
  });

  it.each([
    ['EXTERNAL_SERVICE_ERROR', 502],
    ['SERVICE_UNAVAILABLE', 503],
    ['NCBI_EMAIL_NOT_CONFIGURED', 503],
    ['RATE_LIMIT_EXCEEDED', 429],
    ['CONFLICT', 409],
  ])('%s %i is an answer', (code, status) => {
    expect(isAnswerLost(error(code, status))).toBe(false);
  });

  it('is false for an error that is not the server answering', () => {
    expect(isAnswerLost(new Error('x'))).toBe(false);
  });
});

describe('isRandomTooLarge', () => {
  it('is the refusal of a random order, and no other', () => {
    expect(isRandomTooLarge(error('RANDOM_TOO_LARGE', 422))).toBe(true);
    expect(isRandomTooLarge(error('SEARCH_TOO_LARGE', 422))).toBe(false);
    expect(isRandomTooLarge(new Error('RANDOM_TOO_LARGE'))).toBe(false);
  });
});

describe('searchErrorMessage', () => {
  it.each([
    ['NCBI_EMAIL_NOT_CONFIGURED', 503, 'Searching is not available now. Nothing was saved.'],
    ['SERVICE_UNAVAILABLE', 503, 'Searching is not available now. Nothing was saved.'],
    ['RATE_LIMIT_EXCEEDED', 429, 'Too many requests. Try again in a minute.'],
    ['EXTERNAL_SERVICE_ERROR', 502, 'PubMed did not answer. Nothing was saved.'],
    ['CONFLICT', 409, 'The server sentence'],
    ['VALIDATION_ERROR', 422, 'That did not work. Try again.'],
  ])('%s', (code, status, message) => {
    expect(searchErrorMessage(error(code, status))).toBe(message);
  });

  it("reads a route's own limit, which has no code", () => {
    expect(searchErrorMessage(error(undefined as unknown as string, 429))).toBe(
      'Too many requests. Try again in a minute.',
    );
  });

  it('gives both numbers and the split for a search too large', () => {
    const message = searchErrorMessage(error('SEARCH_TOO_LARGE', 422, {count: 154074, limit: 9999}));
    expect(message).toContain('PubMed found 154,074 records. One search can bring in 9,999.');
    expect(message).toContain('2016:3000[dp]');
  });
});

describe.each([
  ['runErrorMessage', runErrorMessage],
  ['plannedRunMessage', plannedRunMessage],
])('%s', (_, message) => {
  it.each([
    ['AUTHORIZATION_ERROR', 403, 'The server sentence'],
    ['NOT_FOUND', 404, 'The server sentence'],
    ['CONFLICT', 409, 'The server sentence'],
    ['UNKNOWN_ERROR', 404, 'Searching is not available now. Nothing was saved.'],
    ['VALIDATION_ERROR', 422, 'That did not work. Try again.'],
    ['EXTERNAL_SERVICE_ERROR', 502, 'PubMed did not answer. Nothing was saved.'],
  ])('%s %i', (code, status, words) => {
    expect(message(error(code, status))).toBe(words);
  });
});

// A check stands beside what is saved: it never says that nothing was.
describe('checkFailureMessage', () => {
  it.each([
    ['NCBI_EMAIL_NOT_CONFIGURED', 503, 'Searching is not available now. Try again later.'],
    ['SERVICE_UNAVAILABLE', 503, 'Searching is not available now. Try again later.'],
    ['UNKNOWN_ERROR', 404, 'Searching is not available now. Try again later.'],
    ['HTTP_ERROR', 405, 'Searching is not available now. Try again later.'],
    ['EXTERNAL_SERVICE_ERROR', 502, 'Not checked: PubMed did not answer'],
    ['TIMEOUT', 408, 'Not checked: PubMed did not answer'],
    ['RATE_LIMIT_EXCEEDED', 429, 'Too many requests. Try again in a minute.'],
  ])('%s %i', (code, status, words) => {
    expect(checkFailureMessage(error(code, status))).toBe(words);
  });
});

describe('registerErrorMessage', () => {
  const draft = {
    document: {
      version: 1,
      mode: 'blocks',
      concepts: [
        {
          id: 'c1',
          name: 'Heart failure',
          element: null,
          terms: [
            {kind: 'word', text: 'a "b"'},
            {kind: 'mesh', heading: 'Back\\slash', descriptor: 'D1'},
          ],
        },
      ],
      limits: {dates: null, languages: null, types: null, humans: null},
      known_articles: [],
      reused: [],
    } as StrategyDocument,
  };
  const refused = (reason: string, concept_id: string | null = 'c1', term_index: number | null = null) =>
    error('REGISTER_EXPRESSION_REFUSED', 422, {reason, concept_id, term_index});
  const said = (failure: unknown, asked: 'check' | 'words' | 'run' = 'check') =>
    registerErrorMessage(failure, draft, asked);

  it.each(['check', 'words'] as const)('a %s with no answer is only not checked', (asked) => {
    for (const [code, status] of [['NETWORK_ERROR', 0], ['TIMEOUT', 408], ['INTERNAL_ERROR', 500]] as const) {
      expect(said(error(code, status), asked)).toBe('Not checked: no answer came back. Try again.');
    }
  });

  it('only a lost Run says that the search may have been saved', () => {
    expect(said(error('TIMEOUT', 408), 'run')).toContain('may have been saved');
  });

  it.each([
    ['EXTERNAL_SERVICE_ERROR', 502, 'ClinicalTrials.gov did not answer. Nothing was saved. Try again.'],
    ['SERVICE_UNAVAILABLE', 503, 'Searching is not available now. Nothing was saved.'],
    ['UNKNOWN_ERROR', 404, 'Searching is not available now. Nothing was saved.'],
    ['HTTP_ERROR', 405, 'Searching is not available now. Nothing was saved.'],
  ])('a run: %s %i', (code, status, message) => {
    expect(said(error(code, status), 'run')).toBe(message);
  });

  it.each([
    ['EXTERNAL_SERVICE_ERROR', 502, 'Not checked: no answer came back. Try again.'],
    ['SERVICE_UNAVAILABLE', 503, 'Searching is not available now. Try again later.'],
    ['STRATEGY_CHANGED', 409, 'The strategy was changed. Look at the concepts and check again.'],
    ['CONFLICT', 409, 'The server sentence'],
    ['AUTHORIZATION_ERROR', 403, 'The server sentence'],
    ['NOT_FOUND', 404, 'The server sentence'],
    ['UNKNOWN_ERROR', 404, 'Searching is not available now. Try again later.'],
    ['HTTP_ERROR', 405, 'Searching is not available now. Try again later.'],
    ['RATE_LIMIT_EXCEEDED', 429, 'Too many requests. Try again in a minute.'],
    ['VALIDATION_ERROR', 422, 'That did not work. Try again.'],
  ])('a check: %s %i', (code, status, message) => {
    expect(said(error(code, status))).toBe(message);
  });

  it('tells data that changed during the search from a register that did not answer', () => {
    expect(said(error('EXTERNAL_SERVICE_ERROR', 502, {service: 'ClinicalTrials.gov', reason: 'data_changed'}), 'run')).toBe(
      'ClinicalTrials.gov changed its data during the search. Nothing was saved. Try again.',
    );
    expect(said(error('EXTERNAL_SERVICE_ERROR', 502, {service: 'ClinicalTrials.gov'}), 'run')).toContain('did not answer');
  });

  it('names no word and no concept when it is told outside the section', () => {
    const outside = (failure: unknown) => registerErrorMessage(failure, 'unnamed', 'run');
    expect(outside(refused('empty_concept'))).toBe(
      'Nothing can be sent for one of the concepts you picked. Add a full word, or do not pick it.',
    );
    for (const reason of ['double_quote', 'backslash', 'unsendable']) {
      expect(outside(refused(reason, 'c1', 0))).toBe(
        'One of your words has a character that cannot be sent. Change it in Search.',
      );
    }
    expect(outside(refused('too_long', null))).toBe(said(refused('too_long', null)));
  });

  it('gives both numbers and the way to narrow', () => {
    expect(said(error('SEARCH_TOO_LARGE', 422, {count: 154074, limit: 9999}), 'run')).toBe(
      'ClinicalTrials.gov found 154,074 studies. One search can bring in 9,999. Pick one more concept, or use narrower words.',
    );
  });

  it('names the concept or the term from the draft', () => {
    expect(said(refused('empty_concept'))).toBe(
      'Nothing can be sent for "Heart failure". Add a full word, or do not pick it.',
    );
    expect(said(refused('double_quote', 'c1', 0))).toBe(
      '"a "b"" has a character that cannot be sent. Change it in Search.',
    );
    expect(said(refused('backslash', 'c1', 1))).toContain('"Back\\slash"');
    expect(said(refused('unsendable', 'c1', 0))).toContain('has a character that cannot be sent');
    expect(said(refused('too_long', null))).toBe(
      'These concepts have too many words for one search. Pick fewer concepts or remove words.',
    );
    expect(said(refused('text_strategy', null))).toContain('pasted query');
    expect(said(refused('unknown_concept', 'gone'))).toContain('The strategy was changed');
  });

  it('says only that it did not work for a term the draft no longer has', () => {
    expect(said(refused('double_quote', 'c1', 9))).toBe('That did not work. Try again.');
    expect(said(refused('empty_concept', 'gone'))).toBe('That did not work. Try again.');
    expect(said(new Error('x'))).toBe('That did not work. Try again.');
  });
});
