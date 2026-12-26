import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));

import {saveStrategy} from '@/services/strategyService';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/search-strategy';
const MARKER = 'asthma-marker';
const refuse = (status: number, code: string, details: object = {}) =>
  http.put(ROUTE, () => HttpResponse.json({ok: false, error: {code, message: code, details}}, {status}));
const save = () => saveStrategy('p1', {} as never);

describe('a refused strategy save', () => {
  const log = vi.spyOn(console, 'error');
  beforeEach(() => void log.mockReset().mockImplementation(() => undefined));
  afterEach(() => void log.mockReset());

  it('hands a conflict to the page and writes none of its text to the console', async () => {
    const details = {current: {query_text: MARKER}, your_query_text: MARKER};
    server.use(refuse(409, 'STRATEGY_CHANGED', details));
    expect(await save()).toMatchObject({ok: false, error: {status: 409, details}});
    expect(log).not.toHaveBeenCalled();
  });

  it('is logged when it is a failure', async () => {
    server.use(refuse(500, 'INTERNAL'));
    expect((await save()).ok).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
