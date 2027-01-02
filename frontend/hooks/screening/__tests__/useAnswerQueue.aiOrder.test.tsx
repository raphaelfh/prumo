/** The records by AI match as the answer queue hears them, while the team chose one person, AI first. */
import {QueryClientProvider, useQuery} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {http} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  assignmentFor,
  config,
  DECIDE_URL,
  fail,
  ok,
  records,
  RECORDS_URL,
  row,
} from '@/components/screening/__tests__/screening.fixtures';
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {useAiFindings, useAiOrder, useAiResults} from '@/hooks/screening/useScreeningAi';
import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {useSetScreeningPolicy} from '@/hooks/screening/useScreeningPolicy';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {isAiFirst} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const IDS = ['a1', 'a2', 'a3', 'a4'];
const chosen = (shows: 'before' | 'after', decides: 'one_person' | 'two_people' = 'one_person') =>
  config({title_abstract_decides: decides, ai: {title_abstract: {match: true, shows, checking: false, accepted: false}}} as Partial<ScreeningConfigRead>);
const FIRST = chosen('before');
const placed = (above: string[], below: string[] = [], not_scored: string[] = []) => ({line: 45, above, below, not_scored});
let client: AppQueryClient;

function backend(order: ReturnType<typeof placed> | null) {
  const state = {
    order,
    /** The own sorted list, which stays stored and unused. */
    sortedAt: null as string | null,
    asked: 0,
    answered: new Set<string>(),
    bodies: [] as unknown[],
    hold: null as Promise<void> | null,
  };
  const rowOf = (id: string) =>
    row({
      article_id: `art-${id}`,
      assignment_id: id,
      queue_rank: IDS.indexOf(id),
      title: id,
      first_author: id,
      ...(state.answered.has(id) ? {status: 'included' as const, my_decision: 'include' as const} : {}),
      ...(state.sortedAt ? {my_place: 9 - IDS.indexOf(id)} : {}),
    });
  server.use(
    http.get(RECORDS_URL, () => ok({...records(IDS.map(rowOf)), my_order_at: state.sortedAt})),
    http.post('*/api/v1/projects/p1/screening/ai/order', async () => {
      state.asked += 1;
      if (state.hold) await state.hold;
      return state.order ? ok(state.order) : fail(500, 'NO');
    }),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      state.bodies.push({id, ...((await request.json()) as object)});
      state.answered.add(id);
      return ok({
        ...assignmentFor(rowOf(id)),
        status: 'decided',
        my_decision: {id: `d-${id}`, decision: 'include', exclusion_reason: null, rationale: null, created_at: '2026-01-01T00:00:00Z'},
      });
    }),
  );
  return state;
}

function show(cfg = FIRST) {
  client.setQueryData(screeningKeys.config('p1'), cfg);
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  const {result, rerender} = renderHook(
    ({now}) => ({...useAnswerQueue('p1', 'title_abstract'), order: useAiOrder('p1', isAiFirst(now))}),
    {wrapper, initialProps: {now: cfg}},
  );
  return {
    result,
    choose: (now: ScreeningConfigRead) => {
      act(() => void client.setQueryData(screeningKeys.config('p1'), now));
      rerender({now});
    },
    /** The open record is on the reading screen. */
    shown: () => act(() => result.current.queue.shown()),
    answer: (id: string) => act(() => void result.current.queue.answer(id, {decision: 'include'})),
    /** The open record, then the ones read ahead. */
    reads: (ids: string) =>
      waitFor(() => {
        const {open, ahead} = result.current.state;
        expect([open, ...ahead].map((record) => record?.id).join(' ')).toBe(ids);
      }),
  };
}
const orderAgain = () => act(() => client.invalidateQueries({queryKey: screeningKeys.aiOrder('p1')}));

beforeEach(() => {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
});
afterEach(clearAnswerQueues);

it('goes by match, then the records not scored; an id it does not know is left out, a record the order lacks comes last', async () => {
  const state = backend(placed(['a3', 'gone'], ['a2'], ['a4']));
  state.sortedAt = '2026-12-28T10:00:00Z';
  const {answer, reads, shown} = show();
  await reads('a3 a2 a4 a1');
  shown();
  answer('a3');
  answer('a2');
  await waitFor(() => expect(state.bodies).toHaveLength(2));
  // The mark is of the person's own sorting only.
  expect(state.bodies).toEqual([{id: 'a3', decision: 'include'}, {id: 'a2', decision: 'include'}]);
});

it('a new order never changes the open record or one waiting to be saved', async () => {
  const state = backend(placed(['a3', 'a2', 'a1', 'a4']));
  const {result, answer, reads, shown} = show();
  await reads('a3 a2 a1 a4');
  shown();
  state.order = placed(['a4', 'a1', 'a2', 'a3']);
  await orderAgain();
  await reads('a3 a4 a1 a2');

  let release = () => {};
  server.use(
    http.post(DECIDE_URL, async () => {
      await new Promise<void>((done) => {
        release = done;
      });
      return fail(500, 'NO');
    }),
  );
  answer('a3');
  await reads('a4 a1 a2');
  shown();
  state.order = placed(['a3', 'a2', 'a1', 'a4']);
  await orderAgain();
  await reads('a4 a2 a1');
  expect(result.current.state.given?.record.id).toBe('a3');
  release();
});

it('a record that nobody has seen yet gives way to the first by match', async () => {
  const state = backend(placed(['a4', 'a3', 'a2', 'a1']));
  let release = () => {};
  state.hold = new Promise<void>((done) => {
    release = done;
  });
  const {reads} = show();
  await reads('a1 a2 a3 a4');
  release();
  await reads('a4 a3 a2 a1');
});

it('an order that fails to load leaves the usual one and says so', async () => {
  const state = backend(null);
  state.sortedAt = '2026-12-28T10:00:00Z';
  const {result, reads, answer, shown} = show();
  await waitFor(() => expect(result.current.order.isMissing).toBe(true));
  // The usual order is the shared one: the person's own sorting is not of this choice, and nothing says it is on.
  await reads('a1 a2 a3 a4');
  shown();
  answer('a1');
  await waitFor(() => expect(state.bodies).toEqual([{id: 'a1', decision: 'include'}]));
});

it('after a failed order another choice goes by the own sorted list again', async () => {
  const state = backend(null);
  state.sortedAt = '2026-12-28T10:00:00Z';
  const {result, choose, reads, shown} = show();
  await waitFor(() => expect(result.current.order.isMissing).toBe(true));
  await reads('a1 a2 a3 a4');
  shown();
  choose(chosen('after'));
  await reads('a1 a4 a3 a2');
});

it('nothing of the order stays for who may review no more', async () => {
  backend(placed(['a4', 'a3', 'a2', 'a1']));
  const {choose, reads} = show();
  await reads('a4 a3 a2 a1');
  choose({...FIRST, can_review: false});
  expect(client.getQueryData(screeningKeys.aiOrder('p1'))).toBeUndefined();
});

it.each([
  ['after the answer', chosen('after')],
  ['two people', chosen('before', 'two_people')],
])('with %s it is not asked for', async (_, cfg) => {
  const state = backend(placed(['a4', 'a3', 'a2', 'a1']));
  const {reads} = show(cfg);
  await reads('a1 a2 a3 a4');
  expect(state.asked).toBe(0);
});

it('after a change to the choice the order is gone at once', async () => {
  const state = backend(placed(['a4', 'a3', 'a2', 'a1']));
  const {result, choose, reads, shown} = show();
  await reads('a4 a3 a2 a1');
  shown();
  choose(chosen('after'));
  expect(client.getQueryData(screeningKeys.aiOrder('p1'))).toBeUndefined();
  expect(result.current.order.data).toBeUndefined();
  await reads('a4 a1 a2 a3');
  state.order = placed(['a2', 'a1', 'a3', 'a4']);
  choose(FIRST);
  await reads('a4 a2 a1 a3');
  expect(state.asked).toBe(2);
});

it('is read again when the AI has read its last records', async () => {
  const state = backend(placed(['a1', 'a2', 'a3', 'a4']));
  client.setQueryData(screeningKeys.aiProgress('p1'), {state: 'reading'});
  const {reads} = show();
  await reads('a1 a2 a3 a4');
  expect(state.asked).toBe(1);
  state.order = placed(['a4', 'a1', 'a2', 'a3']);
  act(() => void client.setQueryData(screeningKeys.aiProgress('p1'), {state: 'done'}));
  await waitFor(() => expect(state.asked).toBe(2));
});

describe('another choice', () => {
  const inClient = ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const put = (now: ScreeningConfigRead) => act(() => void client.setQueryData(screeningKeys.config('p1'), now));
  let release = () => {};
  /** No reply until the test is over. */
  const never = () => new Promise<Response>((done) => {
    release = () => done(fail(500, 'NO'));
  });
  afterEach(() => release());
  /** What the AI found is served once; whatever is asked for after it stays without a reply. */
  function serveOnce(path: string, data: unknown) {
    let asked = 0;
    server.use(http.post(path, () => ((asked += 1) === 1 ? ok(data) : never())));
  }
  const readsConfig = (now: ScreeningConfigRead) => {
    const state = {asked: 0};
    server.use(http.get('*/api/v1/projects/p1/screening/config', () => ((state.asked += 1), ok(now))));
    return state;
  };
  const TEAM = chosen('after', 'two_people');
  /** Something on the screen reads the config. */
  const useConfig = () => useQuery(screeningConfigQueryOptions('p1'));

  it('takes what the AI found in the open record away at once', async () => {
    serveOnce('*/api/v1/screening/assignments/a1/ai-findings', {state: 'shown', sentence: 'x', findings: [], side: 'exclude'});
    put(FIRST);
    const place = {projectId: 'p1', assignmentId: 'a1', answer: null, isOpen: true, showNow: false, isFirst: true};
    const {result} = renderHook(() => useAiFindings(place), {wrapper: inClient});
    await waitFor(() => expect(result.current.data?.side).toBe('exclude'));
    put(TEAM);
    await waitFor(() => expect(result.current.data).toBeUndefined());
  });

  it('takes the matches of the rows away at once', async () => {
    serveOnce('*/api/v1/projects/p1/screening/ai/results', [{assignment_id: 'a1', state: 'shown', match: 50}]);
    put(FIRST);
    const rows = [{id: 'a1', answer: 'x'}];
    const {result} = renderHook(() => useAiResults('p1', rows, true), {wrapper: inClient});
    await waitFor(() => expect(result.current.size).toBe(1));
    put(TEAM);
    await waitFor(() => expect(result.current.size).toBe(0));
  });

  it.each([
    ['findings kept back', () => server.use(http.post('*/api/v1/screening/assignments/a1/ai-findings', () => ok({state: 'hidden', findings: []})))],
    ['a refused order', () => server.use(http.post('*/api/v1/projects/p1/screening/ai/order', () => fail(409, 'SCREENING_AI_NOT_IN_PHASE')))],
  ])('%s: the choice is read again', async (what, serve) => {
    serve();
    const config = readsConfig(TEAM);
    put(FIRST);
    const place = {projectId: 'p1', assignmentId: 'a1', answer: null, isOpen: true, showNow: false, isFirst: true};
    renderHook(
      () => {
        const {data} = useConfig();
        const isFirst = isAiFirst(data!);
        useAiOrder('p1', isFirst && what === 'a refused order');
        return useAiFindings({...place, isOpen: what === 'findings kept back', isFirst});
      },
      {wrapper: inClient},
    );
    await waitFor(() => expect(config.asked).toBeGreaterThan(0));
    await waitFor(() => expect(client.getQueryData(screeningKeys.config('p1'))).toEqual(TEAM));
  });

  it('saved here, is in the config before that is read again', async () => {
    server.use(
      http.get('*/api/v1/projects/p1/screening/config', never),
      http.put('*/api/v1/projects/p1/screening/policy', () =>
        ok({title_abstract: {id: 't', decides: 'two_people', ai_match: true, match_shows: 'after', line: null}, full_text: null}),
      ),
    );
    put(FIRST);
    const {result} = renderHook(() => useSetScreeningPolicy('p1'), {wrapper: inClient});
    act(() => result.current.mutate({} as Parameters<typeof result.current.mutate>[0]));
    await waitFor(() => expect(client.getQueryData(screeningKeys.config('p1'))).toMatchObject({
      title_abstract_decides: 'two_people', ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: false}},
    }));
  });
});
