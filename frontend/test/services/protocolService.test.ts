import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));

import {restoreProtocolVersion, saveProtocol} from '@/services/protocolService';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol';
const refuse = (status: number, code: string) => () => HttpResponse.json({ok: false, error: {code, message: code, details: {}}}, {status});
const save = () => saveProtocol('p1', {base_version: 1, fields: {} as never, note: null, keep: []});

describe('a refused protocol write', () => {
  const log = vi.spyOn(console, 'error');
  beforeEach(() => void log.mockReset().mockImplementation(() => undefined));
  afterEach(() => void log.mockReset());

  it('is a normal outcome when somebody saved first: not logged as an error', async () => {
    server.use(http.patch(ROUTE, refuse(409, 'FIELD_CLASH')), http.post(`${ROUTE}/versions/2/restore`, refuse(409, 'STALE_VERSION')));
    expect((await save()).ok).toBe(false);
    expect((await restoreProtocolVersion('p1', 2, 3)).ok).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it('is logged when it is a failure', async () => {
    server.use(http.patch(ROUTE, refuse(500, 'INTERNAL')), http.post(`${ROUTE}/versions/2/restore`, refuse(404, 'NOT_FOUND')));
    await save();
    await restoreProtocolVersion('p1', 2, 3);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
