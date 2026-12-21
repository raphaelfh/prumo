/**
 * The AI pre-screen hooks: the state read polls only while a run is active, and every write
 * settles by refetching the screening family (the state, the config and the lists sit under it).
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {AI_RUN_POLL_MS, useAiState, useCalibration, useCancelAiRun, useSetAiVisibility, useStartAiPrescreen} from '@/hooks/screening/useScreeningAi';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const STATE_URL = '*/api/v1/projects/:projectId/screening/ai-run';
const START_URL = '*/api/v1/projects/:projectId/screening/ai-prescreen';
const CANCEL_URL = '*/api/v1/projects/:projectId/screening/ai-run/cancel';
const VISIBILITY_URL = '*/api/v1/projects/:projectId/screening/ai-visibility';

const STATE = {ai_visible: false, ai_visible_since: null, run: null};

function setup() {
  const calls = {state: 0};
  server.use(
    http.get(STATE_URL, () => {
      calls.state += 1;
      return HttpResponse.json({ok: true, data: STATE});
    }),
  );
  const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => ({
      state: useAiState('p1'),
      start: useStartAiPrescreen('p1'),
      cancel: useCancelAiRun('p1'),
      visibility: useSetAiVisibility('p1'),
    }),
    {wrapper},
  );
  return {hook, calls, client};
}

describe('useAiState', () => {
  it('polls only while a run is active and the read has not failed', async () => {
    const {hook, client} = setup();
    await waitFor(() => expect(hook.result.current.state.isSuccess).toBe(true));
    const options = client.getQueryCache().find({queryKey: screeningKeys.aiState('p1')})?.options as unknown as
      | {refetchInterval?: unknown}
      | undefined;
    const interval = options?.refetchInterval as (query: unknown) => number | false;
    expect(interval({state: {data: {run: {active: true}}, error: null}})).toBe(AI_RUN_POLL_MS);
    expect(interval({state: {data: {run: {active: false}}, error: null}})).toBe(false);
    expect(interval({state: {data: {run: null}, error: null}})).toBe(false);
    expect(interval({state: {data: {run: {active: true}}, error: new Error('x')}})).toBe(false);
  });

  it('refetches the calibration once when the run flips from active to idle', async () => {
    const calls = {calibration: 0};
    let active = true;
    server.use(
      http.get(STATE_URL, () => HttpResponse.json({ok: true, data: {...STATE, run: {active}}})),
      http.get('*/api/v1/projects/:projectId/screening/calibration', () => {
        calls.calibration += 1;
        return HttpResponse.json({ok: true, data: {prefix_size: 0, prefix_by_enrollment: [], keys: []}});
      }),
    );
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(() => ({state: useAiState('p1'), calibration: useCalibration('p1')}), {wrapper});
    await waitFor(() => expect(hook.result.current.calibration.isSuccess).toBe(true));
    await waitFor(() => expect(hook.result.current.state.data?.run?.active).toBe(true));
    expect(calls.calibration).toBe(1);

    // Still active: a poll changes nothing.
    await act(async () => void (await hook.result.current.state.refetch()));
    expect(calls.calibration).toBe(1);

    active = false;
    await act(async () => void (await hook.result.current.state.refetch()));
    await waitFor(() => expect(calls.calibration).toBe(2));

    // Idle to idle: no further refetch.
    await act(async () => void (await hook.result.current.state.refetch()));
    expect(calls.calibration).toBe(2);
  });

  it('keys the read under the project, so every screening write refreshes it', () => {
    expect(screeningKeys.aiState('p1').slice(0, 3)).toEqual(screeningKeys.project('p1'));
  });
});

describe('AI writes', () => {
  it('a start refetches the screening family', async () => {
    server.use(http.post(START_URL, () => HttpResponse.json({ok: true, data: STATE})));
    const {hook, calls} = setup();
    await waitFor(() => expect(hook.result.current.state.isSuccess).toBe(true));
    expect(calls.state).toBe(1);

    act(() => hook.result.current.start.mutate());

    await waitFor(() => expect(hook.result.current.start.isSuccess).toBe(true));
    await waitFor(() => expect(calls.state).toBe(2));
  });

  it('a refused cancel still refetches the state', async () => {
    server.use(
      http.post(CANCEL_URL, () =>
        HttpResponse.json({ok: false, error: {code: 'SCREENING_AI_NO_ACTIVE_RUN', message: 'x'}}, {status: 409}),
      ),
    );
    const {hook, calls} = setup();
    await waitFor(() => expect(hook.result.current.state.isSuccess).toBe(true));

    act(() => hook.result.current.cancel.mutate());

    await waitFor(() => expect(hook.result.current.cancel.isError).toBe(true));
    await waitFor(() => expect(calls.state).toBe(2));
  });

  it('turning visibility on sends the flag and refetches', async () => {
    let body: unknown = null;
    server.use(
      http.put(VISIBILITY_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: {...STATE, ai_visible: true}});
      }),
    );
    const {hook, calls} = setup();
    await waitFor(() => expect(hook.result.current.state.isSuccess).toBe(true));

    act(() => hook.result.current.visibility.mutate(true));

    await waitFor(() => expect(hook.result.current.visibility.isSuccess).toBe(true));
    expect(body).toEqual({ai_visible: true});
    await waitFor(() => expect(calls.state).toBe(2));
  });
});
