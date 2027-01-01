/** An entry removed while the form is open takes its answers along. */
import { type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import type { ReviewerDecisionResponse, RunViewResponse } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';
import type { components } from '@/types/api/schema';

import { makeDecision, makeRunView } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

settleRequestsBetweenTests();

let history: ReviewerDecisionResponse[];
let requests: components['schemas']['CreateDecisionRequest'][];
beforeEach(() => {
  history = []; requests = [];
  server.use(
    http.get('*/api/v1/runs/:run/view', () => HttpResponse.json({ok: true, data: {run: {id: 'run', stage: 'extract'}, decisions: history}})),
    http.post('*/api/v1/runs/:run/decisions', async ({request}) => {
      const body = await request.json() as typeof requests[number];
      requests.push(body);
      const decision = makeDecision({id: `d${history.length + 1}`, run_id: 'run', instance_id: body.instance_id, field_id: body.field_id, reviewer_id: 'me', value: body.value!});
      history.push(decision);
      return HttpResponse.json({ok: true, data: decision});
    }),
  );
});

function render(initial: RunViewResponse) {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook(({runDetail, currentUserId}) => useRunValues({runDetail, currentUserId, enabled: true, debounceMs: 60000}),
    {wrapper, initialProps: {runDetail: initial, currentUserId: 'me'}});
}

describe('an entry removed from the run', () => {
  const viewOf = (...ids: string[]) => makeRunView({run: {id: 'run'}, instances: ids.map(id => ({id})) as unknown as RunViewResponse['instances']});

  it('takes its answers and its undo steps along, so nothing is written to it any more', async () => {
    const view = render(viewOf('i', 'kept'));
    act(() => view.result.current.updateValue('i', 'a', 'in the entry'));
    act(() => view.result.current.updateValue('kept', 'a', 'elsewhere'));
    await act(async () => {await view.result.current.saveNow();});
    view.rerender({currentUserId: 'me', runDetail: viewOf('kept')});
    expect(view.result.current.values).toEqual({kept_a: 'elsewhere'});
    expect(view.result.current.undoTarget?.instanceId).toBe('kept');
    await act(async () => {await view.result.current.saveNow();});
    expect(requests).toHaveLength(2);
    await act(async () => {await view.result.current.undoLatestLocalDecision();});
    expect(requests.at(-1)).toMatchObject({instance_id: 'kept', value: {value: null}});
    expect(view.result.current.canUndo).toBe(false);
  });

  it('an entry the run view does not list yet keeps what was typed in it', () => {
    const view = render(viewOf('kept'));
    act(() => view.result.current.updateValue('new', 'a', 'typed'));
    view.rerender({currentUserId: 'me', runDetail: viewOf('kept')});
    view.rerender({currentUserId: 'me', runDetail: viewOf('kept', 'new')});
    expect(view.result.current.values).toEqual({new_a: 'typed'});
  });
});
