/** A lost answer: the same request goes again, with the same id, and makes one thing. */
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}},
}));

import {createOnce, sendRepeatable} from '@/integrations/api/repeat';
import {server} from '@/test/mocks/server';

type Answer = 'lost' | number;
let ids: string[];

/** What the server does with each request in turn; the last one goes on. */
function answers(...list: Answer[]) {
  server.use(
    http.post('*/api/v1/things', async ({request}) => {
      ids.push(((await request.json()) as {request_id: string}).request_id);
      const answer = list.length > 1 ? list.shift() : list[0];
      if (answer === 'lost') return HttpResponse.error();
      return HttpResponse.json(
        answer === 200 ? {ok: true, data: {id: 'x'}} : {ok: false, error: {code: 'NO', message: 'No.'}},
        {status: answer},
      );
    }),
  );
}
const create = (label: string) =>
  createOnce<{id: string}>({label}, (requestId) => ['/api/v1/things', {label, request_id: requestId}]);

beforeEach(() => {
  ids = [];
});

describe('a create whose answer is lost', () => {
  it('goes again by itself, as the same request', async () => {
    answers('lost', 200);
    await expect(create('a')).resolves.toEqual({id: 'x'});
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it('keeps its id for the person who tries again later, and no longer once it was answered', async () => {
    answers('lost', 'lost', 200);
    await expect(create('b')).rejects.toThrow();
    await create('b');
    expect(new Set(ids).size).toBe(1);
    await create('b');
    expect(new Set(ids).size).toBe(2);
  });

  it('is another request after the server said no', async () => {
    answers(422, 200);
    await expect(create('c')).rejects.toThrow();
    await create('c');
    expect(new Set(ids).size).toBe(2);
  });

  it.each([
    ['the next try', ['lost', 'lost', 401, 200]],
    ['the one that goes by itself', ['lost', 429, 200]],
  ] as const)('keeps its id when the server said no to %s: the lost one may have arrived', async (_what, list) => {
    answers(...list);
    for (let refused = ids.length; refused < list.length; refused = ids.length) await create('f').catch(() => null);
    expect(ids).toHaveLength(list.length);
    expect(new Set(ids).size).toBe(1);
  });

  it('keeps its id after an error of the server, which may have come too late', async () => {
    answers(503, 200);
    await expect(create('d')).rejects.toThrow();
    await create('d');
    expect(new Set(ids).size).toBe(1);
  });

  it('two alike at the same time are two things', async () => {
    answers(200);
    await Promise.all([create('e'), create('e')]);
    expect(new Set(ids).size).toBe(2);
  });
});

it('a refusal is never sent again by itself', async () => {
  answers(409);
  await expect(sendRepeatable('/api/v1/things', {method: 'POST', body: {request_id: 'r'}})).rejects.toThrow('No.');
  expect(ids).toEqual(['r']);
});
