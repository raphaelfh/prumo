/** An answer typed where the article takes none any more: what is stored is the answer, the typed one is told as not saved. */
import { type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import type { ReviewerDecisionResponse, RunViewResponse } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';

import { makeDecision, makeRunView } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

settleRequestsBetweenTests();

const viewOf = (stored: Record<string, unknown>, stage: 'extract' | 'consensus' = 'extract'): RunViewResponse => makeRunView({
  run: {id: 'run', stage}, instances: [{id: 'i'}],
  current_values: Object.entries(stored).map(([field_id, value]) => ({instance_id: 'i', field_id, value: {value}, decision: 'edit'})),
  decisions: Object.entries(stored).map(([field_id, value]) => makeDecision({id: `d-${field_id}`, run_id: 'run', instance_id: 'i', field_id, reviewer_id: 'me', value: {value}})),
});

function render(runDetail: RunViewResponse) {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook(({runDetail, enabled}) => useRunValues({runDetail, currentUserId: 'me', enabled, debounceMs: 60000}),
    {wrapper, initialProps: {runDetail, enabled: true}});
}

it('while the article takes answers, the form shows what is typed', () => {
  const view = render(viewOf({a: 'stored'}));
  act(() => view.result.current.updateValue('i', 'a', 'typed'));
  expect(view.result.current).toMatchObject({values: {i_a: 'typed'}, refused: {}});
});

it.each([
  ['this person may not answer any more', viewOf({a: 'stored', c: 7}), false],
  ['the article is being compared', viewOf({a: 'stored', c: 7}, 'consensus'), true],
])('%s: the stored answer shows, and the typed one as refused', (_why, runDetail, enabled) => {
  const view = render(viewOf({a: 'stored', c: 7}));
  act(() => view.result.current.updateValue('i', 'a', 'typed'));
  act(() => view.result.current.updateValue('i', 'b', 'new'));
  // A number is typed as text and stored as a number: that one is saved.
  act(() => view.result.current.updateValue('i', 'c', '7'));
  view.rerender({runDetail, enabled});
  expect(view.result.current.values).toEqual({i_a: 'stored', i_c: 7});
  expect(view.result.current.refused).toEqual({i_a: 'typed', i_b: 'new'});
});

it('an answer saved here after the last read is stored', async () => {
  server.use(http.post('*/api/v1/runs/:run/decisions', () => HttpResponse.json({ok: true, data:
    makeDecision({id: 'mine', run_id: 'run', instance_id: 'i', field_id: 'a', reviewer_id: 'me', value: {value: 'typed'}}) satisfies ReviewerDecisionResponse})));
  const view = render(viewOf({a: 'stored'}));
  act(() => view.result.current.updateValue('i', 'a', 'typed'));
  await act(async () => {await view.result.current.saveNow();});
  view.rerender({runDetail: viewOf({a: 'stored'}), enabled: false});
  expect(view.result.current).toMatchObject({values: {i_a: 'typed'}, refused: {}});
});
