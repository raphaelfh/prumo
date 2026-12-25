import {describe, expect, it} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';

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
