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
  const error = (status: number, code: string) => new ApiError(code, code, status);

  it.each([
    ['another strategy version', error(409, 'STRATEGY_CHANGED'), t('suggest', 'changed')],
    ['too many requests', error(429, 'RATE_LIMITED'), t('protocolStart', 'draftTooMany')],
    ['no queue', error(503, 'SERVICE_UNAVAILABLE'), t('suggest', 'notStarted')],
    ['a lost answer', error(0, 'NETWORK_ERROR'), t('suggest', 'notStarted')],
    ['no key', error(409, 'MISSING_API_KEY'), t('suggest', 'noKey')],
    ['a retired engine', error(409, 'LLM_ENGINE_RETIRED'), t('protocolStart', 'draftEngineRetired')],
    ['a connection gone', error(409, 'LLM_ENDPOINT_UNAVAILABLE'), t('protocolStart', 'draftConnectionUnavailable')],
    ['any other refusal', error(403, 'FORBIDDEN'), t('suggest', 'notStarted')],
  ])('says what happened with %s', (_case, given, message) => {
    expect(message).not.toBe('');
    expect(startMessage(given)).toBe(message);
    expect(startMessage(given)).not.toMatch(rawCode);
  });
});
