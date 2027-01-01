/** The same person answers in a second tab, or the article moves on, while this form is open. */
import { type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import type { ReviewerDecisionResponse, RunViewResponse } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';
import { extraction } from '@/lib/copy/extraction';
import { useLeaveGuardStore } from '@/stores/leaveGuard';
import type { components } from '@/types/api/schema';

import { makeDecision, makeRunView } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

settleRequestsBetweenTests();

const KINDS = ['extraction', 'quality_assessment'] as const;
type Stage = 'extract' | 'consensus' | 'finalized';
type Body = components['schemas']['CreateDecisionRequest'];

/** The server: every decision of the caller, oldest first, and its stage. */
let stored: ReviewerDecisionResponse[];
let requests: Body[];
let stage: Stage;
/** What the next writes meet: stored and answered, refused, or stored with the answer lost. */
let network: 'up' | 'down' | 'answer lost';

const store = (field: string, value: Record<string, unknown>, instance = 'i') => {
  const n = stored.length + 1;
  const decision = makeDecision({id: `d${n}`, run_id: 'run', instance_id: instance, field_id: field, reviewer_id: 'me', value,
    created_at: `2026-08-01T12:00:${String(n).padStart(2, '0')}Z`});
  stored.push(decision);
  return decision;
};
const headOf = (body: Body) => stored.filter(d => d.instance_id === body.instance_id && d.field_id === body.field_id).at(-1);

beforeEach(() => {
  stored = []; requests = []; stage = 'extract'; network = 'up';
  vi.mocked(toast.error).mockClear();
  server.use(
    http.get('*/api/v1/runs/:run/view', () => HttpResponse.json({ok: true, data: read()})),
    http.post('*/api/v1/runs/:run/decisions', async ({request}) => {
      const body = await request.json() as Body;
      requests.push(body);
      if (network === 'down') return HttpResponse.json({ok: false, error: {code: 'X', message: 'no'}}, {status: 503});
      if (stage !== 'extract') return HttpResponse.json({ok: false, error: {code: 'BAD_REQUEST', message: 'stage'}}, {status: 400});
      if (body.expected_current_decision_id && body.expected_current_decision_id !== headOf(body)?.id) {
        return HttpResponse.json({ok: false, error: {code: 'DECISION_CONFLICT', message: 'changed'}}, {status: 409});
      }
      const decision = store(body.field_id, body.value!, body.instance_id);
      return network === 'answer lost' ? HttpResponse.error() : HttpResponse.json({ok: true, data: decision});
    }),
  );
});

/** The run view as the server would answer now. */
function read(kind: typeof KINDS[number] = 'extraction', entries: string[] = []): RunViewResponse {
  const heads = new Map(stored.map(d => [`${d.instance_id}_${d.field_id}`, d]));
  return makeRunView({run: {id: 'run', kind, stage}, decisions: [...stored],
    instances: entries.map(id => ({id})) as unknown as RunViewResponse['instances'],
    current_values: [...heads.values()].map(d => ({instance_id: d.instance_id, field_id: d.field_id, value: d.value!, decision: 'edit'}))});
}

function open(runDetail = read(), debounceMs = 20) {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const hook = renderHook(({runDetail}) => useRunValues({runDetail, currentUserId: 'me', enabled: true, debounceMs}), {wrapper, initialProps: {runDetail}});
  return Object.assign(hook, {
    type: (value: unknown, field = 'a', instance = 'i') => act(() => hook.result.current.updateValue(instance, field, value)),
    refetch: (view = read()) => act(async () => hook.rerender({runDetail: view})),
  });
}
/** Past the debounce: whatever would be written by itself has been. */
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 120)));
const answers = () => stored.map(d => d.value!.value);

describe('a newer answer from another tab', () => {
  it.each(KINDS)('%s: an answer nobody touched here becomes the newer one, and nothing is written', async kind => {
    store('a', {value: 'old'});
    const form = open(read(kind));
    store('a', {value: 'newer'});
    await form.refetch(read(kind));
    expect(form.result.current.values).toEqual({i_a: 'newer'});
    await settle();
    expect(requests).toEqual([]);
    form.type('after it');
    await settle();
    expect(answers()).toEqual(['old', 'newer', 'after it']);
  });

  it('also where this tab had saved its own answer before', async () => {
    const form = open();
    form.type('mine');
    await settle();
    store('a', {value: 'newer'});
    await form.refetch();
    expect(form.result.current.values).toEqual({i_a: 'newer'});
    await settle();
    expect(answers()).toEqual(['mine', 'newer']);
  });

  it('in consensus too, where the form is only read', async () => {
    store('a', {value: 'old'});
    stage = 'consensus';
    const form = open();
    store('a', {value: 'newer'});
    await form.refetch();
    expect(form.result.current.values).toEqual({i_a: 'newer'});
  });

  it.each(KINDS)('%s: an answer being typed here stays, and does not overwrite it', async kind => {
    store('a', {value: 'old'});
    const form = open(read(kind), 60_000);
    form.type('typed here');
    store('a', {value: 'newer'});
    await form.refetch(read(kind));
    await act(async () => {await expect(form.result.current.saveNow()).rejects.toThrow();});
    expect(answers()).toEqual(['old', 'newer']);
    expect(form.result.current.values).toEqual({i_a: 'typed here'});
    expect(form.result.current.conflicted).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(extraction.reviewDecisionConflict);
    expect(toast.error).not.toHaveBeenCalledWith(extraction.errors_autoSaveFailed);
    // The person decides: this page's answer goes on top of the newer one.
    await act(async () => {expect(await form.result.current.resumeDraftAfterConflict()).toBe(true);});
    await act(async () => {await form.result.current.saveNow();});
    expect(answers()).toEqual(['old', 'newer', 'typed here']);
  });

  it('where nothing was answered when the typing began, it is not overwritten either', async () => {
    const form = open(read(), 60_000);
    form.type('typed here');
    store('a', {value: 'newer'});
    await form.refetch();
    await act(async () => {await expect(form.result.current.saveNow()).rejects.toThrow();});
    expect(answers()).toEqual(['newer']);
    expect(form.result.current.conflicted).toBe(true);
  });

  it('typing the old answer back is still not the newer one: the person is asked', async () => {
    store('a', {value: 'old'});
    const form = open(read(), 60_000);
    form.type('typed here');
    store('a', {value: 'newer'});
    await form.refetch();
    form.type('old');
    await act(async () => {await expect(form.result.current.saveNow()).rejects.toThrow();});
    expect(answers()).toEqual(['old', 'newer']);
  });

  it('going on in a conflict shows the newer answers of the questions nobody touched here', async () => {
    store('a', {value: 'old'}); store('b', {value: 'old b'});
    const form = open(read(), 60_000);
    form.type('typed here');
    store('a', {value: 'newer'}); store('b', {value: 'newer b'});
    await act(async () => {await expect(form.result.current.saveNow()).rejects.toThrow();});
    await act(async () => {await form.result.current.resumeDraftAfterConflict();});
    expect(form.result.current.values).toEqual({i_a: 'typed here', i_b: 'newer b'});
    await act(async () => {await form.result.current.saveNow();});
    expect(answers()).toEqual(['old', 'old b', 'newer', 'newer b', 'typed here']);
  });

  it('entries added and removed meanwhile keep the same rules', async () => {
    store('a', {value: 'old'}, 'kept'); store('a', {value: 'gone'}, 'removed');
    const form = open(read('extraction', ['kept', 'removed']), 60_000);
    form.type('typed here', 'b', 'kept');
    form.type('first words', 'a', 'added');
    store('a', {value: 'newer'}, 'kept'); store('b', {value: 'from the other tab'}, 'added');
    await form.refetch(read('extraction', ['kept', 'added']));
    expect(form.result.current.values).toEqual({
      kept_a: 'newer', kept_b: 'typed here', added_a: 'first words', added_b: 'from the other tab',
    });
    await act(async () => {await form.result.current.saveNow();});
    expect(requests.map(r => `${r.instance_id}_${r.field_id}`).sort()).toEqual(['added_a', 'kept_b']);
  });
});

describe('a refetch around this tab\'s own writes', () => {
  it('a view read before the save does not bring the old answer back', async () => {
    store('a', {value: 'old'});
    const before = read();
    const form = open(before);
    form.type('typed');
    await settle();
    await form.refetch({...before});
    expect(form.result.current.values).toEqual({i_a: 'typed'});
    await settle();
    expect(answers()).toEqual(['old', 'typed']);
  });

  it.each(['newer', null] as const)('a save that failed, then a refetch (%s in the other tab)', async other => {
    store('a', {value: 'old'});
    const form = open();
    network = 'down';
    form.type('typed');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    network = 'up';
    if (other) store('a', {value: other});
    await form.refetch();
    await act(async () => {await form.result.current.saveNow().catch(() => undefined);});
    expect(answers()).toEqual(other ? ['old', other] : ['old', 'typed']);
    expect(form.result.current.conflicted).toBe(other !== null);
  });

  it('a save stored without its answer arriving is no conflict when it is tried again', async () => {
    store('a', {value: 'old'});
    const form = open();
    network = 'answer lost';
    form.type('typed');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    network = 'up';
    await act(async () => {await form.result.current.saveNow();});
    expect(answers()).toEqual(['old', 'typed']);
    expect(form.result.current.conflicted).toBe(false);
    form.type('typed on');
    await settle();
    expect(answers()).toEqual(['old', 'typed', 'typed on']);
  });

  it('a save whose answer was lost is settled once the refetch shows it stored', async () => {
    const form = open();
    network = 'answer lost';
    form.type('typed');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    network = 'up';
    await form.refetch();
    await act(async () => {await form.result.current.saveNow();});
    expect(answers()).toEqual(['typed']);
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
  });
});

describe('leaving, and an article that moved on', () => {
  it('"Leave without saving" sends nothing as the page goes', async () => {
    network = 'down';
    const form = open();
    form.type('typed');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    const sent = requests.length;
    network = 'up';
    act(() => useLeaveGuardStore.getState().pages[0].confirmed('/elsewhere'));
    await act(async () => form.unmount());
    await settle();
    expect(requests).toHaveLength(sent);
    expect(stored).toEqual([]);
  });

  it('a person who stays after all, and types on, is saved again', async () => {
    network = 'down';
    const form = open();
    form.type('typed');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    act(() => useLeaveGuardStore.getState().pages[0].confirmed(null));
    network = 'up';
    form.type('typed on');
    await settle();
    expect(answers()).toEqual(['typed on']);
  });

  it.each(['up', 'down'] as const)('consensus began elsewhere, network %s: the change is said to be lost', async connection => {
    const form = open(read(), 60_000);
    form.type('typed');
    stage = 'consensus';
    network = connection;
    await form.refetch();
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    // Nothing can store it now, so the question offers no "Save and leave".
    expect(useLeaveGuardStore.getState().pages.map(page => page.canSave())).toEqual([false]);
    vi.mocked(toast.error).mockClear();
    await act(async () => {await expect(form.result.current.saveNow()).rejects.toThrow();});
    expect(toast.error).toHaveBeenCalledWith(extraction.reviewDecisionTooLate);
  });
});
