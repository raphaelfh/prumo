/** What a person reads when a request fails: one mapping, the same for JSON answers and downloads. */
import {AuthRetryableFetchError} from '@supabase/supabase-js';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {apiBlobClient, apiClient} from '@/integrations/api/client';

const getSession = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession}}}));

const CONNECTION = 'prumo could not be reached. Check your internet connection and try again.';
const SERVER = 'prumo could not answer. Try again in a moment.';
const SIGNED_IN = {data: {session: {access_token: 'tok'}}, error: null};

getSession.mockResolvedValue(SIGNED_IN);
afterEach(() => {
  vi.restoreAllMocks();
  getSession.mockResolvedValue(SIGNED_IN);
});

const answer = (status: number, body: string, type = 'application/json') =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {status, headers: {'Content-Type': type}}));
const refusal = (status: number, error: object) => answer(status, JSON.stringify({ok: false, error, trace_id: 'tr'}));

describe.each([
  ['apiClient', () => apiClient('/api/v1/x')],
  ['apiBlobClient', () => apiBlobClient('/api/v1/x')],
])('%s', (_name, call) => {
  it.each(['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'])(
    'says the connection failed, whatever the browser calls it (%s)',
    async (message) => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError(message));
      await expect(call()).rejects.toMatchObject({name: 'ApiError', code: 'NETWORK_ERROR', status: 0, message: CONNECTION});
    },
  );

  it('says the same when the session could not be renewed for want of a network', async () => {
    getSession.mockResolvedValue({data: {session: null}, error: new AuthRetryableFetchError('Load failed', 0)});
    await expect(call()).rejects.toMatchObject({code: 'NETWORK_ERROR', status: 0, message: CONNECTION});
  });

  it('asks to sign in when there is no session', async () => {
    getSession.mockResolvedValue({data: {session: null}, error: null});
    await expect(call()).rejects.toMatchObject({code: 'AUTH_REQUIRED', status: 401, message: 'You are signed out. Sign in to go on.'});
  });

  it('never shows the page of a proxy', async () => {
    answer(504, '<html><body>Gateway Timeout</body></html>', 'text/html');
    await expect(call()).rejects.toMatchObject({code: 'UNKNOWN_ERROR', status: 504, message: SERVER});
  });

  it('a 404 that is not ours is a server that is away, not a record that is gone', async () => {
    answer(404, '404 page not found', 'text/plain');
    await expect(call()).rejects.toMatchObject({status: 502, message: SERVER});
  });

  it.each(['INTERNAL_ERROR', 'HTTP_ERROR'])('hides what the server says of its own failure (%s)', async (code) => {
    refusal(500, {code, message: 'Zotero operation failed: KeyError'});
    await expect(call()).rejects.toMatchObject({code, status: 500, message: SERVER, traceId: 'tr'});
  });

  it('keeps a 5xx that the server worded for people', async () => {
    refusal(502, {code: 'EXTERNAL_SERVICE_ERROR', message: 'PubMed: did not answer. Nothing was saved.'});
    await expect(call()).rejects.toMatchObject({
      code: 'EXTERNAL_SERVICE_ERROR',
      status: 502,
      message: 'PubMed: did not answer. Nothing was saved.',
    });
  });

  it('keeps the server’s words, code and details of a 4xx', async () => {
    refusal(409, {code: 'STALE_VALUE', message: 'Somebody changed it first.', details: {current: 'x'}});
    await expect(call()).rejects.toMatchObject({
      code: 'STALE_VALUE',
      status: 409,
      message: 'Somebody changed it first.',
      details: {current: 'x'},
    });
  });

  it('words a limit that answers without the envelope', async () => {
    answer(429, JSON.stringify({error: 'Rate limit exceeded: 5 per 1 minute'}));
    await expect(call()).rejects.toMatchObject({
      code: 'UNKNOWN_ERROR',
      status: 429,
      message: 'Too many requests. Wait a minute and try again.',
    });
  });

  it.each([
    [{type: 'string_too_long', loc: ['body', 'fields', 'review_title'], msg: 'String should have at most 500 characters'},
      'Check “Review title”. It should have at most 500 characters.'],
    [{type: 'too_long', loc: ['body', 'keywords'], msg: 'List should have at most 20 items after validation, not 21'},
      'Check “Keywords”. It should have at most 20 items, not 21.'],
    [{type: 'value_error', loc: ['body', 'exclusion_reasons', 2], msg: 'Value error, Each reason can be listed once'},
      'Check “Exclusion reasons”. Each reason can be listed once.'],
    [{type: 'value_error', loc: ['body'], msg: 'Value error, Choose a file.'}, 'Choose a file.'],
    // Nothing the person typed is wrong: the page sent something else than the server reads.
    [{type: 'missing', loc: ['body', 'base_version'], msg: 'Field required'},
      'prumo could not read what was sent. Reload the page and try again.'],
  ])('words a refused field %#', async (error, message) => {
    const details = {errors: [error, {type: 'missing', loc: ['body', 'other'], msg: 'Field required'}]};
    refusal(422, {code: 'VALIDATION_ERROR', message: 'body.x: raw (+1 more)', details});
    await expect(call()).rejects.toMatchObject({code: 'VALIDATION_ERROR', status: 422, message, details});
  });

  it('keeps a validation error that the service worded itself', async () => {
    refusal(422, {code: 'VALIDATION_ERROR', message: 'This address is already in the team.', details: {field: 'email'}});
    await expect(call()).rejects.toMatchObject({message: 'This address is already in the team.'});
  });
});

it('a request that takes too long says so', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new Error('aborted'), {name: 'AbortError'}));
  await expect(apiClient('/api/v1/x')).rejects.toMatchObject({
    code: 'TIMEOUT',
    status: 408,
    message: 'prumo took too long to answer. Try again in a moment.',
  });
});

it('a download that the caller stops is not a failure to word', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new Error('aborted'), {name: 'AbortError'}));
  await expect(apiBlobClient('/api/v1/x')).rejects.toMatchObject({name: 'AbortError'});
});
