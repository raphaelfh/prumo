/** The records in the order of a random check, as the answer queue hears them, and what it drops of the AI. */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {http} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {assignmentFor, config, DECIDE_URL, ok, records, RECORDS_URL, row} from '@/components/screening/__tests__/screening.fixtures';
import {useAiCheck} from '@/hooks/screening/useAiCheck';
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {useScreeningConfig} from '@/hooks/screening/useScreeningConfig';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {onAnnounced} from '@/lib/screening/announce';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAiCheckRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {checkRead} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const IDS = ['a1', 'a2', 'a3', 'a4', 'a5'];
const chosen = (checking: boolean, shows: 'before' | 'after' = 'after') =>
  config({
    title_abstract_decides: 'one_person',
    ai: {title_abstract: {match: true, shows, checking, accepted: false}},
  } as Partial<ScreeningConfigRead>);
let client: AppQueryClient;
let heard: string[];
let stopHearing = () => {};

/** The draw, of which the server gives the first `gives` that wait. */
function backend(draw: string[], {gives = 25, cfg = chosen(true)} = {}) {
  const state = {
    draw,
    cfg,
    asked: 0,
    over: {} as Partial<ScreeningAiCheckRead>,
    answered: new Set<string>(),
    bodies: [] as unknown[],
  };
  const rowOf = (id: string) =>
    row({
      article_id: `art-${id}`,
      assignment_id: id,
      queue_rank: IDS.indexOf(id),
      title: id,
      first_author: id,
      ...(state.answered.has(id) ? {status: 'included' as const, my_decision: 'include' as const} : {}),
    });
  server.use(
    http.get('*/api/v1/projects/p1/screening/config', () => ok(state.cfg)),
    http.get(RECORDS_URL, () => ok(records(IDS.map(rowOf)))),
    http.get('*/api/v1/projects/p1/screening/ai/check', () => {
      state.asked += 1;
      const next = state.draw.filter((id) => !state.answered.has(id)).slice(0, gives);
      return ok(checkRead({kept: state.answered.size, answered: state.answered.size, next, ...state.over}));
    }),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      state.bodies.push(await request.json());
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

const wrapper = ({children}: {children: ReactNode}) => (
  <QueryClientProvider client={client}>
    <MemoryRouter>{children}</MemoryRouter>
  </QueryClientProvider>
);

function show(cfg: ScreeningConfigRead) {
  client.setQueryData(screeningKeys.config('p1'), cfg);
  const {result, rerender} = renderHook(
    ({now}) => ({...useAnswerQueue('p1', 'title_abstract'), check: useAiCheck('p1', now, true)}),
    {wrapper, initialProps: {now: cfg}},
  );
  const {queue} = result.current;
  return {
    result,
    choose: (now: ScreeningConfigRead) => {
      act(() => void client.setQueryData(screeningKeys.config('p1'), now));
      rerender({now});
    },
    shown: () => act(() => queue.shown()),
    answer: (id: string) => act(() => void queue.answer(id, {decision: 'include'})),
    step: () => act(() => queue.step(1)),
    reads: (ids: string) =>
      waitFor(() => {
        const {open, ahead} = result.current.state;
        expect([open, ...ahead].map((record) => record?.id).join(' ')).toBe(ids);
      }),
  };
}

beforeEach(() => {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  heard = [];
  stopHearing = onAnnounced((text) => heard.push(text));
});
afterEach(() => {
  stopHearing();
  clearAnswerQueues();
});

it('goes by the draw, and by it still when the next records come', async () => {
  const state = backend(['a4', 'a2', 'a5', 'a1', 'a3'], {gives: 3});
  const {answer, reads, shown} = show(chosen(true));
  await reads('a4 a2 a5 a1');
  shown();
  answer('a4');
  await waitFor(() => expect(state.asked).toBe(2));
  // The fourth of the draw is known now, and stands before the one that no read has named.
  await reads('a2 a5 a1 a3');
  // The draw brought it, not the person's own sorting.
  expect(state.bodies).toEqual([{decision: 'include'}]);
});

it('a read that names fewer keeps the places of the ones before', async () => {
  const state = backend(['a4', 'a2', 'a5', 'a1', 'a3'], {gives: 3});
  const {reads, result} = show(chosen(true));
  await reads('a4 a2 a5 a1');
  state.draw = ['a3'];
  await act(() => result.current.check.refetch());
  await reads('a4 a2 a5 a3');
});

it('J leaves a gap, and whoever comes back starts at it', async () => {
  const state = backend(['a4', 'a2', 'a5', 'a1', 'a3']);
  const first = show(chosen(true));
  await first.reads('a4 a2 a5 a1');
  first.shown();
  first.step();
  first.shown();
  first.answer('a2');
  await waitFor(() => expect(state.answered.has('a2')).toBe(true));
  await waitFor(() => expect(first.result.current.state.open?.id).toBe('a5'));

  clearAnswerQueues();
  client.clear();
  const again = show(chosen(true));
  await again.reads('a4 a5 a1 a3');
});

it('says how far it is after each answer, and once that ten are kept', async () => {
  const state = backend(['a4', 'a2', 'a5', 'a1', 'a3']);
  const {answer, reads, shown} = show(chosen(true));
  await reads('a4 a2 a5 a1');
  shown();
  answer('a4');
  await waitFor(() => expect(heard).toEqual(['Random check: 1 of 10 kept']));
  state.over = {state: 'ready', kept: 10};
  shown();
  answer('a2');
  await waitFor(() => expect(heard).toEqual(['Random check: 1 of 10 kept', 'Random check: 10 kept. A manager can see the result.']));
  shown();
  answer('a5');
  await waitFor(() => expect(state.asked).toBe(4));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(heard).toHaveLength(2);
});

it('is not asked for again after an answer while none is open', async () => {
  const state = backend(['a1'], {cfg: chosen(false)});
  state.over = {state: 'none', check_id: null, can_start: true, pool: 40};
  const {answer, reads, shown, result} = show(chosen(false));
  await reads('a1 a2 a3 a4');
  await waitFor(() => expect(result.current.check.data?.pool).toBe(40));
  shown();
  answer('a1');
  answer('a2');
  await waitFor(() => expect(state.bodies).toHaveLength(2));
  await act(() => client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
  expect(state.asked).toBe(1);
  expect(heard).toEqual([]);
});

it('a check that starts takes away what the AI said, and a record nobody has seen gives way', async () => {
  backend(['a4', 'a2', 'a5', 'a1', 'a3']);
  server.use(http.post('*/api/v1/projects/p1/screening/ai/order', () => ok({line: 1, above: ['a3'], below: [], not_scored: []})));
  const held = [
    screeningKeys.aiOrder('p1'),
    screeningKeys.aiDifferences('p1'),
    screeningKeys.aiProgress('p1'),
    screeningKeys.aiResults('p1', 'first', ['a1:x']),
    screeningKeys.aiFindings('first', 'a1:x'),
  ];
  client.setQueryData(held[0], {line: 1, above: ['a3'], below: [], not_scored: []});
  held.slice(1).forEach((key) => client.setQueryData(key, [{said: 'by the AI'}]));
  const {choose, reads} = show(chosen(false, 'before'));
  await reads('a3 a1 a2 a4');
  choose(chosen(true, 'before'));
  held.forEach((key) => expect(client.getQueryData(key)).toBeUndefined());
  await reads('a4 a2 a5 a1');
});

it('a check that ended elsewhere is found out, and the setup is read again', async () => {
  const state = backend([], {cfg: chosen(true)});
  state.over = {state: 'result'};
  client.setQueryData(screeningKeys.config('p1'), chosen(true));
  renderHook(() => useScreeningConfig('p1'), {wrapper});
  await waitFor(() => expect(client.isFetching()).toBe(0));
  state.cfg = chosen(false);
  show(chosen(true));
  await waitFor(() =>
    expect(client.getQueryData<ScreeningConfigRead>(screeningKeys.config('p1'))?.ai?.title_abstract.checking).toBe(false),
  );
});
