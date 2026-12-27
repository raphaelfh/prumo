/** The request for ten records of a query: where its text goes, and how long it may take. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {readPubmedRecords} from '@/services/searchService';
import {recordsRead} from '@/test/helpers/searchHarness';

const fetchMock = vi.fn<typeof fetch>();
const answer = () => new Response(JSON.stringify({ok: true, data: recordsRead()}));

beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

/** The server answers after `ms`; the request ends sooner when it is given up. */
const answerAfter = (ms: number) =>
  fetchMock.mockImplementation(
    (_url, init) =>
      new Promise((resolve, reject) => {
        setTimeout(() => resolve(answer()), ms);
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), {name: 'AbortError'})));
      }),
  );

describe('readPubmedRecords', () => {
  it('the query is in the body only', async () => {
    fetchMock.mockImplementation(async () => answer());
    const stored = () => JSON.stringify([{...localStorage}, {...sessionStorage}]);
    const before = stored();
    const result = await readPubmedRecords('p1', 'secretword', 'best', 0);
    expect(result).toEqual({ok: true, data: recordsRead()});
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/projects\/p1\/searches\/pubmed\/records$/);
    expect(JSON.parse(String(init?.body))).toEqual({query_text: 'secretword', order: 'best', page: 0});
    expect(JSON.stringify(init?.headers)).not.toContain('secretword');
    expect(stored()).toBe(before);
  });

  it('a page that takes 45 seconds still arrives', async () => {
    vi.useFakeTimers();
    answerAfter(45_000);
    const slow = readPubmedRecords('p1', 'asthma', 'best', 0);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await slow).toMatchObject({ok: true});

    answerAfter(90_000);
    const settled = vi.fn();
    const never = readPubmedRecords('p1', 'asthma', 'best', 0);
    void never.then(settled);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await never).toMatchObject({ok: false, error: {status: 408}});
  });
});
