/**
 * A number and the unit a person chose, through `useRunValues` and the shape
 * the server stores: `canonicalize_value` turns the form's
 * `{value: {value, unit}}` into the flat `{value, unit}`.
 */
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import type { ReviewerDecisionResponse, RunViewResponse } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';
import type { components } from '@/types/api/schema';

import { makeRunView } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));

settleRequestsBetweenTests();

let stored: ReviewerDecisionResponse[];
const canonical = ({value, ...rest}: Record<string, unknown>) =>
  value && typeof value === 'object' && 'unit' in value
    ? {value: Number((value as {value?: unknown}).value), unit: value.unit}
    : {value, ...rest};

beforeEach(() => {
  stored = [];
  server.use(http.post('*/api/v1/runs/:run/decisions', async ({request}) => {
    const body = await request.json() as components['schemas']['CreateDecisionRequest'];
    const decision = {...body, id: String(stored.length + 1), run_id: 'run', reviewer_id: 'me', rationale: null,
      proposal_record_id: body.proposal_record_id ?? null, created_at: `2026-09-15T00:00:0${stored.length + 1}Z`,
      value: canonical(body.value!)} as ReviewerDecisionResponse;
    stored.push(decision);
    return HttpResponse.json({ok: true, data: decision});
  }));
});

const ai = {id: 'p1', instanceId: 'i', fieldId: 'a', value: {value: 9, unit: 'thousands'}};

/** The form as it opens on what the server holds now. */
function open() {
  const last = stored.at(-1);
  const runDetail = makeRunView({
    run: {id: 'run'}, decisions: stored,
    proposals: [{id: 'p1', run_id: 'run', instance_id: 'i', field_id: 'a', source: 'ai', source_user_id: null,
      proposed_value: {value: 9, unit: 'thousands'}, confidence_score: null, rationale: null,
      created_at: '2026-09-15T00:00:00Z'}] as RunViewResponse['proposals'],
    current_values: last ? [{instance_id: 'i', field_id: 'a', value: last.value, decision: 'edit'}] : [],
  });
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useRunValues({runDetail, currentUserId: 'me', enabled: true, debounceMs: 60000}), {wrapper}).result;
}

it('the unit outlives save, reload, accept and undo', async () => {
  const first = open();
  act(() => first.current.updateValue('i', 'a', {value: '15.48', unit: 'thousands'}));
  await act(async () => {await first.current.saveNow();});
  expect(stored.at(-1)?.value).toEqual({value: 15.48, unit: 'thousands'});

  const reload = open();
  expect(reload.current.values).toEqual({i_a: {value: 15.48, unit: 'thousands'}});
  await act(async () => {await reload.current.saveNow();});
  expect(stored).toHaveLength(1);

  await act(async () => {await reload.current.acceptProposal(ai);});
  expect(reload.current.values).toEqual({i_a: {value: 9, unit: 'thousands'}});
  expect(reload.current.isAccepted(ai)).toBe(true);
  await act(async () => {await reload.current.undoLatestLocalDecision();});
  expect(reload.current.values).toEqual({i_a: {value: 15.48, unit: 'thousands'}});
});
