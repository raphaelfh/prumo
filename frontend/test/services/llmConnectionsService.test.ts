import {beforeEach, describe, expect, it, vi} from 'vitest';

const {apiClientMock} = vi.hoisted(() => ({apiClientMock: vi.fn()}));
vi.mock('@/integrations/api/client', () => ({apiClient: apiClientMock}));

import {addConnection, fetchMyConnections, fetchProjectConnections} from '@/services/llmConnectionsService';

beforeEach(() => vi.clearAllMocks());

describe('llmConnectionsService reads', () => {
  it('GETs the two routes and returns ErrorResult data', async () => {
    apiClientMock.mockResolvedValueOnce([{id: 'c1'}]);
    expect(await fetchMyConnections()).toEqual({ok: true, data: [{id: 'c1'}]});
    expect(apiClientMock).toHaveBeenLastCalledWith('/api/v1/me/connections');

    apiClientMock.mockResolvedValueOnce([]);
    await fetchProjectConnections('p1');
    expect(apiClientMock).toHaveBeenLastCalledWith('/api/v1/projects/p1/connections');
  });

  it('never throws across the boundary', async () => {
    apiClientMock.mockRejectedValueOnce(new Error('boom'));
    const result = await fetchMyConnections();
    expect(result.ok).toBe(false);
  });
});

describe('addConnection', () => {
  const body = {provider: 'openai', label: 'OpenAI', api_key: 'k', base_url: null, allowed_models: []};
  const ROUTES = [
    [null, '/api/v1/me/connections'],
    ['p1', '/api/v1/projects/p1/connections'],
  ] as const;

  it.each(ROUTES)('stores the key and asks its company about it (project %s)', async (projectId, path) => {
    apiClientMock.mockResolvedValueOnce({id: 'c1'}).mockResolvedValueOnce({validation_status: 'ok', error: null});
    expect(await addConnection(projectId, body)).toEqual({ok: true, data: 'works'});
    expect(apiClientMock.mock.calls).toEqual([
      [path, {method: 'POST', body}],
      [`${path}/c1/verify`, {method: 'POST'}],
    ]);
  });

  it.each(ROUTES)('does not keep a key its company refuses (project %s)', async (projectId, path) => {
    apiClientMock
      .mockResolvedValueOnce({id: 'c1'})
      .mockResolvedValueOnce({validation_status: 'failed', error: 'unauthorized'})
      .mockResolvedValueOnce({deleted: true, id: 'c1'});
    expect(await addConnection(projectId, body)).toEqual({ok: true, data: 'refused'});
    expect(apiClientMock).toHaveBeenLastCalledWith(`${path}/c1`, {method: 'DELETE'});
  });

  it('says so when a refused key could not be removed again', async () => {
    apiClientMock
      .mockResolvedValueOnce({id: 'c1'})
      .mockResolvedValueOnce({validation_status: 'failed', error: 'unauthorized'})
      .mockRejectedValueOnce(new Error('timeout'));
    expect(await addConnection(null, body)).toEqual({ok: true, data: 'refusedKept'});
  });

  it('keeps a key that could not be checked', async () => {
    apiClientMock.mockResolvedValueOnce({id: 'c1'}).mockResolvedValueOnce({validation_status: 'failed', error: 'unreachable'});
    expect(await addConnection(null, body)).toEqual({ok: true, data: 'unchecked'});
    apiClientMock.mockResolvedValueOnce({id: 'c1'}).mockRejectedValueOnce(new Error('timeout'));
    expect(await addConnection(null, body)).toEqual({ok: true, data: 'unchecked'});
    expect(apiClientMock).toHaveBeenCalledTimes(4);
  });

  it('a key that was not stored is a failure, and nothing is checked', async () => {
    apiClientMock.mockRejectedValueOnce(new Error('You already have a key for OpenAI'));
    expect(await addConnection(null, body)).toMatchObject({ok: false, error: {message: 'You already have a key for OpenAI'}});
    expect(apiClientMock).toHaveBeenCalledOnce();
  });
});
