import {describe, expect, it} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {runMessage, startMessage} from '@/lib/search/suggestionMessages';
import {suggestionRun} from '@/test/helpers/searchHarness';

type Code = NonNullable<ReturnType<typeof suggestionRun>['error_code']>;

/** A record, so that a new code of the server does not compile until it has a case here. */
const BY_CODE: Record<Code, string> = {
  MISSING_API_KEY: t('suggest', 'noKey'),
  ENGINE_RETIRED: t('protocolStart', 'draftEngineRetired'),
  LLM_ENDPOINT_UNAVAILABLE: t('protocolStart', 'draftConnectionUnavailable'),
  INVALID_OUTPUT: t('suggest', 'unreadable'),
  TIMEOUT: t('protocolStart', 'draftTimeout'),
  STOPPED: t('suggest', 'stopped'),
  ACCESS_LOST: t('suggest', 'accessLost'),
  CONCEPT_GONE: t('suggest', 'conceptGone'),
  SUGGEST_FAILED: t('suggest', 'failed'),
};

const rawCode = /[A-Z]{2,}_[A-Z_]+/;

describe('runMessage', () => {
  it.each(Object.entries(BY_CODE))('says why a run failed with %s', (code, message) => {
    const said = runMessage(suggestionRun({status: 'failed', error_code: code as Code, candidates: []}));
    expect(message).not.toBe('');
    expect(said).toBe(message);
    expect(said).not.toMatch(rawCode);
  });

  it('says that the AI suggested nothing, and nothing about a run that has no news', () => {
    expect(runMessage(suggestionRun({status: 'nothing', candidates: []}))).toBe(t('suggest', 'nothing'));
    expect(runMessage(suggestionRun({status: 'done'}))).toBeNull();
    expect(runMessage(suggestionRun({status: 'running'}))).toBeNull();
  });
});

describe('startMessage', () => {
  const error = (status: number, code: string, message = code, details?: Record<string, unknown>) =>
    new ApiError(code, message, status, undefined, details);

  it.each([
    ['another strategy version', error(409, 'STRATEGY_CHANGED'), t('suggest', 'changed')],
    ['another engine', error(409, 'ENGINE_CHANGED'), t('suggest', 'engineChanged')],
    [
      'the quota of an hour',
      error(429, 'RATE_LIMIT_EXCEEDED', 'Too many term suggestions. Try again in 12 minutes.', {retry_after: 700}),
      'Too many term suggestions. Try again in 12 minutes.',
    ],
    ['too many requests', error(429, 'RATE_LIMITED'), t('protocolStart', 'draftTooMany')],
    ['no queue', error(503, 'SERVICE_UNAVAILABLE'), t('suggest', 'notStarted')],
    ['a lost answer', error(0, 'NETWORK_ERROR'), 'No answer came back. Try again: it will not start twice.'],
    ['no key', error(409, 'MISSING_API_KEY'), t('suggest', 'noKey')],
    ['a retired engine', error(409, 'LLM_ENGINE_RETIRED'), t('protocolStart', 'draftEngineRetired')],
    ['a connection gone', error(409, 'LLM_ENDPOINT_UNAVAILABLE'), t('protocolStart', 'draftConnectionUnavailable')],
    ['a role lost', error(403, 'FORBIDDEN', 'Reviewers only.'), 'Reviewers only.'],
    ['a project not found', error(404, 'NOT_FOUND', 'Project not found.'), 'Project not found.'],
    ['any other refusal', error(422, 'VALIDATION_ERROR'), t('suggest', 'notStarted')],
  ])('says what happened with %s', (_case, given, message) => {
    expect(message).not.toBe('');
    expect(startMessage(given)).toBe(message);
    expect(startMessage(given)).not.toMatch(rawCode);
  });
});
