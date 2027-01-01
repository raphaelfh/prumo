/** What a reopened article published before: shown, and kept only on request. */
import { type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import type { ReviewerDecisionResponse, RunViewResponse } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';
import { extraction } from '@/lib/copy/extraction';
import type { components } from '@/types/api/schema';

import { makeDecision, makeRunView, section, textField } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

settleRequestsBetweenTests();

let history: ReviewerDecisionResponse[];
let requests: components['schemas']['CreateDecisionRequest'][];
const row = (field: string, value: Record<string, unknown>) => {
  const decision = makeDecision({id: `d${history.length + 1}`, run_id: 'run', instance_id: 'i', field_id: field, reviewer_id: 'me', value});
  history.push(decision);
  return decision;
};
beforeEach(() => {
  history = []; requests = [];
  server.use(
    http.get('*/api/v1/runs/:run/view', () => HttpResponse.json({ok: true, data: {run: {id: 'run', stage: 'extract'}, decisions: history}})),
    http.post('*/api/v1/runs/:run/decisions', async ({request}) => {
      const body = await request.json() as typeof requests[number];
      requests.push(body);
      return HttpResponse.json({ok: true, data: row(body.field_id, body.value!)});
    }),
  );
});

const proposal = (field: string, value: unknown, source: string) => ({id: `${source}-${field}`, run_id: 'run', instance_id: 'i', field_id: field, source,
  source_user_id: null, proposed_value: {value}, confidence_score: null, rationale: null, created_at: '2026-09-15T00:00:00Z'});
const published = (field: string, value: unknown) => proposal(field, value, 'system');

function setup(proposals: unknown[]) {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const runDetail = makeRunView({run: {id: 'run'}, proposals: proposals as RunViewResponse['proposals'],
    entity_types: [section({id: 's', fields: [textField('a', 'A'), textField('b', 'B')]})]});
  return renderHook(() => useRunValues({runDetail, currentUserId: 'me', enabled: true, debounceMs: 60000}), {wrapper});
}

describe('what the reopened article published before', () => {
  /** The server's rule: it copies the published value and skips a coordinate the caller answered. */
  const serveKeep = (seeds: Record<string, unknown>) => {
    const asked: {instance_id: string; field_id: string}[][] = [];
    server.use(http.post('*/api/v1/runs/:run/decisions/keep-published', async ({request}) => {
      const {coordinates} = await request.json() as {coordinates: {instance_id: string; field_id: string}[]};
      asked.push(coordinates);
      const decisions = coordinates.map(c => row(c.field_id, {value: seeds[c.field_id]}));
      return HttpResponse.json({ok: true, data: {decisions}}, {status: 201});
    }));
    return asked;
  };

  it('shows the published value beside an empty form, never as the answer', () => {
    const view = setup([published('a', 'Old'), proposal('b', 'AI', 'ai')]);
    expect(view.result.current.publishedBefore).toEqual({i_a: 'Old'});
    expect(view.result.current.values).toEqual({});
  });

  it('counts as left out what has no answer on the form, however it got there', async () => {
    serveKeep({a: 'Old'});
    const view = setup([published('a', 'Old'), published('b', 7)]);
    const left = () => view.result.current.unkept.map(c => c.fieldId);
    expect(left()).toEqual(['a', 'b']);
    act(() => view.result.current.updateValue('i', 'b', 'new'));
    expect(left()).toEqual(['a']);
    act(() => view.result.current.updateValue('i', 'b', ''));
    expect(left()).toEqual(['a', 'b']);
    act(() => view.result.current.updateValue('i', 'b', 'new'));
    await act(() => view.result.current.saveNow());
    act(() => view.result.current.updateValue('i', 'b', ''));
    await act(() => view.result.current.saveNow());
    expect(left()).toEqual(['a', 'b']);
    await act(async () => {await view.result.current.keepPublished([{instanceId: 'i', fieldId: 'a'}]);});
    expect(left()).toEqual(['b']);
    await act(async () => {await view.result.current.undoLatestLocalDecision();});
    expect(left()).toEqual(['a', 'b']);
  });

  it('keeps all of them in one request, as the caller\'s own answers, and writes nothing again', async () => {
    const asked = serveKeep({a: 'Old', b: 7});
    const view = setup([published('a', 'Old'), published('b', 7)]);
    await act(async () => {await view.result.current.keepPublished([{instanceId: 'i', fieldId: 'a'}, {instanceId: 'i', fieldId: 'b'}]);});
    expect(asked).toEqual([[{instance_id: 'i', field_id: 'a'}, {instance_id: 'i', field_id: 'b'}]]);
    expect(view.result.current.values).toEqual({i_a: 'Old', i_b: 7});
    await act(() => view.result.current.saveNow());
    expect(requests).toEqual([]);
  });

  it('a kept value is an answer like any other: the next edit guards on it, and undo takes it back', async () => {
    serveKeep({a: 'Old'});
    const view = setup([published('a', 'Old')]);
    await act(async () => {await view.result.current.keepPublished([{instanceId: 'i', fieldId: 'a'}]);});
    const kept = history.at(-1)!.id;
    await act(async () => {await view.result.current.undoLatestLocalDecision();});
    expect(requests.at(-1)).toMatchObject({field_id: 'a', value: {value: null}, expected_current_decision_id: kept});
    expect(view.result.current.values.i_a ?? null).toBeNull();
  });

  it('writes what was typed first, and says so when it cannot keep', async () => {
    server.use(http.post('*/api/v1/runs/:run/decisions/keep-published', () =>
      HttpResponse.json({ok: false, error: {code: 'FAILED', message: 'No'}}, {status: 500})));
    const view = setup([published('a', 'Old')]);
    act(() => view.result.current.updateValue('i', 'b', 'typed'));
    let ok = true;
    await act(async () => {ok = await view.result.current.keepPublished([{instanceId: 'i', fieldId: 'a'}]);});
    expect(ok).toBe(false);
    expect(requests.map(r => r.field_id)).toEqual(['b']);
    expect(view.result.current.values.i_a).toBeUndefined();
    expect(view.result.current.error).toBe(extraction.reviewDecisionSaveFailed);
  });
});
