/** The records read as the answer queue hears it: the person's own places, else the starting order. */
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

import {
  assignmentFor,
  DECIDE_URL,
  ftConfig,
  ok,
  records,
  RECORDS_URL,
  row,
} from '@/components/screening/__tests__/screening.fixtures';
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningPhase} from '@/services/screeningService';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const IDS = ['a1', 'a2', 'a3', 'a4'];
let client: AppQueryClient;

/** The read gives `sorted.places` once there is one; what it leaves out, an older API does not know. */
function backend(phase: ScreeningPhase) {
  const state = {
    sorted: null as {at: string; places: Record<string, number>} | null,
    answered: new Set<string>(),
    bodies: [] as unknown[],
  };
  const rowOf = (id: string) =>
    row({
      phase,
      article_id: `art-${id}`,
      assignment_id: id,
      queue_rank: IDS.indexOf(id),
      title: id,
      first_author: id,
      ...(state.answered.has(id) ? {status: 'included' as const, my_decision: 'include' as const} : {}),
      ...(state.sorted ? {my_place: state.sorted.places[id]} : {}),
    });
  server.use(
    http.get(RECORDS_URL, () =>
      ok({...records(IDS.map(rowOf), phase), ...(state.sorted ? {my_order_at: state.sorted.at} : {})}),
    ),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      const body = (await request.json()) as object;
      state.bodies.push({id, ...body});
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

function show(phase: ScreeningPhase) {
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  const {result} = renderHook(() => useAnswerQueue('p1', phase), {wrapper});
  return {
    /** The open record is on the reading screen. */
    shown: () => result.current.queue.shown(),
    answer: (id: string) => act(() => void result.current.queue.answer(id, {decision: 'include'})),
    /** The open record, then the ones read ahead. */
    reads: (ids: string) =>
      waitFor(() => {
        const {open, ahead} = result.current.state;
        expect([open, ...ahead].map((record) => record?.id).join(' ')).toBe(ids);
      }),
  };
}
const readAgain = () => act(() => client.invalidateQueries({queryKey: screeningKeys.records('p1')}));

beforeEach(() => {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  client.setQueryData(screeningKeys.config('p1'), ftConfig());
});
afterEach(clearAnswerQueues);

it("follows the person's own places once they come, with gaps, and says so of the records they brought", async () => {
  const state = backend('title_abstract');
  const {answer, reads, shown} = show('title_abstract');
  await reads('a1 a2 a3 a4');
  shown();
  state.sorted = {at: '2026-12-28T10:00:00Z', places: {a1: 9, a2: 7, a3: 4, a4: 0}};
  await readAgain();
  await reads('a1 a4 a3 a2');
  answer('a1');
  answer('a4');
  await waitFor(() => expect(state.bodies).toHaveLength(2));
  expect(state.bodies).toEqual([
    {id: 'a1', decision: 'include'},
    {id: 'a4', decision: 'include', from_sorted_list: true},
  ]);
});

it.each(['title_abstract', 'full_text'] as const)('without places %s keeps the starting order and sends no mark', async (phase) => {
  const state = backend(phase);
  const {answer, reads} = show(phase);
  await reads('a1 a2 a3 a4');
  await readAgain();
  answer('a1');
  await waitFor(() => expect(state.bodies).toEqual([{id: 'a1', decision: 'include'}]));
  await reads('a2 a3 a4');
});
