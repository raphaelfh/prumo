/** What the AI found is asked for only where it may show, once per place, and never drawn at another. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {
  useAiDifferences,
  useAiFindings,
  useAiOffer,
  useAiReading,
  useAiResults,
  useSetAiLine,
  useStartAiReading,
} from '@/hooks/screening/useScreeningAi';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const API = '*/api/v1/projects/p1/screening/ai';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const PROGRESS = {state: 'done', why: null, model: 'M', total: 2, read: 2, no_abstract: 0, failed: 0, last_read_at: null, line: null};
const OFFER = {model: 'M', key_owner: 'user', price_level: null, records: 2, no_abstract: 0, record_limit: 3, tokens_in: 1, tokens_out: 1, identity: 'i'};

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({defaultOptions: {queries: {retry: false}}});
});
const wrapper = ({children}: {children: ReactNode}) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));

describe('useAiFindings', () => {
  const place = (over = {}) => ({
    projectId: 'p1', assignmentId: 'a1', answer: 'mine', isOpen: true, showNow: false, isFirst: false, ...over,
  });
  function findings(reply: (id: string) => Promise<Response> | Response) {
    const asked: {id: string; body: unknown}[] = [];
    server.use(
      http.post('*/api/v1/screening/assignments/:id/ai-findings', async ({params, request}) => {
        asked.push({id: String(params.id), body: await request.json()});
        return reply(String(params.id));
      }),
    );
    return asked;
  }

  it('asks for no finding while Criteria is closed, unanswered or on another record', async () => {
    const asked = findings((id) => ok({state: 'shown', sentence: id, findings: []}));
    const {result, rerender} = renderHook((props) => useAiFindings(props), {
      wrapper,
      initialProps: place({isOpen: false}) as Parameters<typeof useAiFindings>[0],
    });
    rerender(place({answer: null}));
    rerender(place({assignmentId: null}));
    await settle();
    expect(asked).toEqual([]);
    expect(result.current.data).toBeUndefined();

    rerender(place());
    await waitFor(() => expect(result.current.data?.sentence).toBe('a1'));
    expect(asked).toEqual([{id: 'a1', body: {show_now: false}}]);

    // Unanswered, "Show now" asks, and says so.
    rerender(place({assignmentId: 'a2', answer: null, showNow: true}));
    await waitFor(() => expect(asked[1]).toEqual({id: 'a2', body: {show_now: true}}));
  });

  it('keeps nothing of the last record while the next is read', async () => {
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    findings(async (id) => {
      if (id === 'a2') await held;
      return ok({state: 'shown', sentence: id, findings: []});
    });
    const {result, rerender} = renderHook((props) => useAiFindings(props), {wrapper, initialProps: place()});
    await waitFor(() => expect(result.current.data?.sentence).toBe('a1'));
    rerender(place({assignmentId: 'a2'}));
    expect(result.current.data).toBeUndefined();
    release();
    await waitFor(() => expect(result.current.data?.sentence).toBe('a2'));
    rerender(place({assignmentId: 'a2', isOpen: false}));
    expect(result.current.data).toBeUndefined();
  });

  it('is not asked again by a screening write or by a new focus', async () => {
    const asked = findings((id) => ok({state: 'shown', sentence: id, findings: []}));
    const {result} = renderHook(() => useAiFindings(place()), {wrapper});
    await waitFor(() => expect(result.current.data).toBeDefined());
    await act(() => client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
    act(() => void window.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(asked).toHaveLength(1);
  });
});

describe('useAiResults', () => {
  function results() {
    const asked: string[][] = [];
    server.use(
      http.post(`${API}/results`, async ({request}) => {
        const body = (await request.json()) as {assignment_ids: string[]; phase: string};
        expect(body.phase).toBe('title_abstract');
        asked.push(body.assignment_ids);
        return ok(body.assignment_ids.map((id) => ({assignment_id: id, state: 'shown', match: 50, above_line: null, unfit: null})));
      }),
    );
    return asked;
  }

  it('asks once for all the rows, and drops the result of a record whose answer changed', async () => {
    const asked = results();
    const rows = (answer: string) => [{id: 'a1', answer: 'x'}, {id: 'a2', answer}];
    const {result, rerender} = renderHook(({records}) => useAiResults('p1', records, true), {
      wrapper,
      initialProps: {records: rows('y')},
    });
    await waitFor(() => expect(result.current.size).toBe(2));
    expect(asked).toEqual([['a1', 'a2']]);
    rerender({records: rows('undone')});
    expect([...result.current.keys()]).toEqual(['a1']);
    await waitFor(() => expect(result.current.size).toBe(2));
  });

  it('asks nothing for no row or while off, and then holds nothing', async () => {
    const asked = results();
    const {result, rerender} = renderHook(
      ({records, isOn}) => useAiResults('p1', records, isOn),
      {wrapper, initialProps: {records: [] as {id: string; answer: string}[], isOn: true}},
    );
    await settle();
    expect(asked).toEqual([]);
    rerender({records: [{id: 'a1', answer: 'x'}], isOn: true});
    await waitFor(() => expect(result.current.size).toBe(1));
    rerender({records: [{id: 'a1', answer: 'x'}], isOn: false});
    expect(result.current.size).toBe(0);
  });
});

describe('useAiDifferences', () => {
  it('asks nothing while off, and then holds nothing', async () => {
    let asked = 0;
    server.use(http.post(`${API}/differences`, () => ((asked += 1), ok([{assignment_id: 'a1', unclear: [], settle: null}]))));
    const {result, rerender} = renderHook(({isOn}) => useAiDifferences('p1', isOn), {wrapper, initialProps: {isOn: false}});
    await settle();
    expect(asked).toBe(0);
    rerender({isOn: true});
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    rerender({isOn: false});
    expect(result.current.data).toBeUndefined();
  });
});

describe('the reading and its offer', () => {
  it('asks for neither until it is shown', async () => {
    const asked: string[] = [];
    server.use(
      http.get(API, () => (asked.push('progress'), ok(PROGRESS))),
      http.get(`${API}/offer`, () => (asked.push('offer'), ok({offer: OFFER, outdated: 0, not_read: 0}))),
    );
    const {result, rerender} = renderHook(
      ({isShown}) => ({reading: useAiReading('p1', isShown), offer: useAiOffer('p1', isShown)}),
      {wrapper, initialProps: {isShown: false}},
    );
    await settle();
    expect(asked).toEqual([]);
    rerender({isShown: true});
    await waitFor(() => expect(result.current.offer.data?.offer.records).toBe(2));
    expect(asked.sort()).toEqual(['offer', 'progress']);
  });

  it('a start puts what the server answers in its place', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(`${API}/reading`, async ({request}) => {
        bodies.push(await request.json());
        return ok({...PROGRESS, state: 'reading'});
      }),
    );
    const {result} = renderHook(() => useStartAiReading('p1'), {wrapper});
    act(() => void result.current.mutate({action: 'read', consent: OFFER as never}));
    await waitFor(() => expect(client.getQueryData(screeningKeys.aiProgress('p1'))).toMatchObject({state: 'reading'}));
    expect(bodies).toEqual([{action: 'read', phase: 'title_abstract', consent: OFFER}]);
  });

  it('a changed offer takes the place of the one shown', async () => {
    const changed = {...OFFER, records: 9};
    client.setQueryData(screeningKeys.aiOffer('p1'), {offer: OFFER, outdated: 4, not_read: 0});
    server.use(
      http.post(`${API}/reading`, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'SCREENING_AI_OFFER_CHANGED', message: 'x', details: {offer: changed}}},
          {status: 409},
        ),
      ),
    );
    const {result} = renderHook(() => useStartAiReading('p1'), {wrapper});
    act(() => void result.current.mutate({action: 'read', consent: OFFER as never}));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData(screeningKeys.aiOffer('p1'))).toEqual({offer: changed, outdated: 4, not_read: 0});
  });

  it('a line is stored on the choice that was read', async () => {
    const bodies: unknown[] = [];
    server.use(http.put(`${API}/line`, async ({request}) => (bodies.push(await request.json()), ok(PROGRESS))));
    const {result} = renderHook(() => useSetAiLine('p1'), {wrapper});
    act(() => void result.current.mutate({value: 38, policyId: 'pol1'}));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(bodies).toEqual([{phase: 'title_abstract', value: 38, expected_policy_id: 'pol1'}]);
  });
});
