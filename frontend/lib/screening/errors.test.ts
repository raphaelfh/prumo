import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {engineProblemSentence} from '@/lib/ai/engineProblem';
import {
  answerErrorMessage,
  answerFailure,
  screeningErrorMessage,
  type AnswerFailure,
} from '@/lib/screening/errors';

// Every code the screening map translates, with what the answer queue does when an answer meets it.
const CODES: Record<string, AnswerFailure> = {
  SCREENING_CONFIG_FROZEN: 'stay',
  SCREENING_TOO_FEW_REVIEWERS: 'stay',
  SCREENING_POLICY_CHANGED: 'stay',
  SCREENING_CONFIRM_NEEDED: 'needs_setup',
  VALIDATION_ERROR: 'stay',
  NCBI_EMAIL_NOT_CONFIGURED: 'stay',
  SERVICE_UNAVAILABLE: 'send_again',
  SCREENING_REVIEWER_CAP: 'go_on',
  SETTLED_BY_COLLEAGUE: 'go_on',
  LEFT_FULL_TEXT: 'go_on',
  SCREENING_UNKNOWN_EXCLUSION_REASON: 'look_again',
  SCREENING_NOT_CONFIGURED: 'stay',
  SCREENING_STALE_DECISIONS: 'look_again',
  SCREENING_NOT_IN_CONFLICT: 'go_on',
  SCREENING_DECISION_FINAL: 'go_on',
  SCREENING_PHASE_ADVANCED: 'go_on',
  SCREENING_NOT_LAST_ANSWER: 'go_on',
  SCREENING_UNDO_CLOSED: 'go_on',
  SCREENING_DECISION_NOT_IN_PHASE: 'stay',
  SCREENING_REASON_REQUIRED: 'stay',
  SCREENING_AI_NO_PROTOCOL: 'stay',
  SCREENING_AI_NOT_IN_PHASE: 'stay',
  SCREENING_AI_CHECK_OPEN: 'stay',
  SCREENING_AI_CHECK_NOT_READY: 'stay',
  SCREENING_AI_CHECK_CHANGED: 'stay',
  SCREENING_AI_OFFER_CHANGED: 'stay',
  SCREENING_AI_NOTHING_TO_RUN: 'stay',
};
const MAPPED_CODES = Object.keys(CODES);

describe('answerFailure', () => {
  it('has a row above for every code of the map', () => {
    const source = readFileSync('frontend/lib/screening/errors.ts', 'utf8');
    const table = source.slice(source.indexOf('const CODES'), source.indexOf('\n};'));
    const written = [...table.matchAll(/^ {2}([A-Z_]+):/gm)].map((match) => match[1]);
    expect(written.sort()).toEqual([...MAPPED_CODES].sort());
  });

  it.each(Object.entries(CODES))('%s: %s', (code, group) => {
    expect(answerFailure(new ApiError(code, 'x', 409))).toBe(group);
  });

  it.each([
    [0, 'send_again'],
    [408, 'send_again'],
    [500, 'send_again'],
    [502, 'send_again'],
    [429, 'wait'],
    [404, 'go_on'],
    [403, 'stay'],
    [401, 'stay'],
    [409, 'stay'],
  ] as const)('a code nobody knows, with status %i: %s', (status, group) => {
    expect(answerFailure(new ApiError('SOMETHING_NEW', 'x', status))).toBe(group);
  });

  it('stays on an error that did not come from the server', () => {
    expect(answerFailure(new Error('boom'))).toBe('stay');
  });
});

describe('answerErrorMessage', () => {
  const needed = (affected?: number) =>
    new ApiError('SCREENING_CONFIRM_NEEDED', 'x', 409, undefined, affected === undefined ? undefined : {affected});

  it.each([
    [12, '12 articles already have extraction or quality data. A manager confirms the start in Who decides.'],
    [1200, '1,200 articles already have extraction or quality data. A manager confirms the start in Who decides.'],
    [1, '1 article already has extraction or quality data. A manager confirms the start in Who decides.'],
    [undefined, 'Some articles already have extraction or quality data. A manager confirms the start in Who decides.'],
  ])('names the %s articles of a start that a manager confirms', (affected, text) => {
    expect(answerErrorMessage(needed(affected))).toBe(text);
  });

  it('is the screening wording for the rest', () => {
    expect(answerErrorMessage(new ApiError('SCREENING_REVIEWER_CAP', 'x', 409))).toBe(
      'This article already has all its reviewers.',
    );
  });
});

describe('screeningErrorMessage', () => {
  it.each(MAPPED_CODES)('maps %s to copy without a placeholder', (code) => {
    const message = screeningErrorMessage(new ApiError(code, 'x', 409));
    expect(message).not.toBe('');
    expect(message).not.toContain('{{');
    // A mapped code never falls through to the status fallback.
    expect(message).not.toBe('Something went wrong. Please try again.');
  });

  it('maps a validation error to the generic validation copy', () => {
    expect(screeningErrorMessage(new ApiError('VALIDATION_ERROR', 'x', 422))).toBe(
      'That was not accepted. Check what you entered and try again.',
    );
  });

  it('says a decision is final', () => {
    expect(screeningErrorMessage(new ApiError('SCREENING_DECISION_FINAL', 'x', 409))).toBe(
      'You already decided on this article. Decisions are final.',
    );
  });

  it.each([
    ['MISSING_API_KEY', 'MISSING_API_KEY'],
    ['LLM_ENGINE_RETIRED', 'ENGINE_RETIRED'],
    ['LLM_ENDPOINT_UNAVAILABLE', 'LLM_ENDPOINT_UNAVAILABLE'],
  ] as const)('%s is said as everywhere the AI is used', (code, problem) => {
    const error = new ApiError(code, 'x', 409);
    expect(screeningErrorMessage(error)).toBe(engineProblemSentence(problem));
    expect(answerFailure(error)).toBe('stay');
  });

  it('without a connection it says that, and the answer can be sent again', () => {
    const error = new ApiError('NETWORK_ERROR', 'x', 0);
    expect(screeningErrorMessage(error)).toBe('prumo could not be reached. Check your internet connection and try again.');
    expect(answerFailure(error)).toBe('send_again');
  });

  it('falls back by status', () => {
    expect(screeningErrorMessage(new ApiError('UNKNOWN', 'x', 403))).toBe(
      'You do not have permission to do this.',
    );
    expect(screeningErrorMessage(new ApiError('UNKNOWN', 'x', 404))).toBe('This article no longer exists.');
    expect(screeningErrorMessage(new ApiError('UNKNOWN', 'x', 500))).toBe(
      'Something went wrong. Please try again.',
    );
    expect(screeningErrorMessage(new Error('boom'))).toBe('Something went wrong. Please try again.');
  });

  it.each([
    ['SCREENING_PHASE_ADVANCED', 'This article is already in full-text screening.'],
    ['SCREENING_DECISION_NOT_IN_PHASE', 'That decision is not available in this phase.'],
    ['SCREENING_REASON_REQUIRED', 'Pick an exclusion reason.'],
    ['SCREENING_UNKNOWN_EXCLUSION_REASON', "The protocol's exclusion reasons changed. Pick again."],
  ])('words %s', (code, text) => {
    expect(screeningErrorMessage(new ApiError(code, 'x', 409))).toBe(text);
  });
});
