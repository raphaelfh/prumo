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
/** As the server keeps it: a typed number is the number, its unit beside it. */
const canon = (value: Record<string, unknown>) => {
  const inner = value.value as {value: unknown; unit: string} | string | null;
  const [typed, rest] = inner && typeof inner === 'object' && 'unit' in inner ? [inner.value, {unit: inner.unit}] : [inner, {}];
  return {...value, ...rest, value: typeof typed === 'string' && /^\d+$/.test(typed) ? Number(typed) : typed};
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
      const head = headOf(body);
      const value = canon(body.value!);
      const same = !!head && JSON.stringify(head.value) === JSON.stringify(value);
      if (!same && body.expected_current_decision_id !== undefined && body.expected_current_decision_id !== (head?.id ?? null)) {
        return HttpResponse.json({ok: false, error: {code: 'DECISION_CONFLICT', message: 'changed'}}, {status: 409});
      }
      const decision = same ? head : store(body.field_id, value, body.instance_id);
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
/** The form has saved itself: the server holds these answers, and nothing waits to be sent. */
const saved = (form: ReturnType<typeof open>, ...expected: unknown[]) =>
  waitFor(() => {
    expect(answers()).toEqual(expected);
    expect(form.result.current.saveState).toBe('saved');
  });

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
    await saved(form, 'old', 'newer', 'after it');
  });

  it('also where this tab had saved its own answer before', async () => {
    const form = open();
    form.type('mine');
    await saved(form, 'mine');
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

  it('nor where this page never heard of it: a first answer given in both tabs', async () => {
    const form = open();
    store('a', {value: 'from tab B'});
    form.type('from tab A');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    expect(answers()).toEqual(['from tab B']);
    expect(form.result.current.conflicted).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(extraction.reviewDecisionConflict);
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

describe('a step on an answer that another tab changed', () => {
  const ai = {id: 'p1', instanceId: 'i', fieldId: 'a', value: 'AI'};
  /** The screen reads the run again on its own; here it is fed what the server holds. */
  const taken = async (form: ReturnType<typeof open>, step: () => Promise<boolean>) => {
    vi.mocked(toast.error).mockClear();
    await act(async () => {expect(await step()).toBe(false);});
    await form.refetch();
    expect(vi.mocked(toast.error).mock.calls).toEqual([[extraction.reviewAnswerNewer]]);
    expect(form.result.current).toMatchObject({conflicted: false, error: null});
    expect(form.result.current.values.i_a).toBe('newer');
  };

  it('Undo shows the newer answer, forgets its steps, and the one before on another question still works', async () => {
    const form = open();
    form.type('other', 'b');
    await saved(form, 'other');
    form.type('one');
    await saved(form, 'other', 'one');
    form.type('two');
    await saved(form, 'other', 'one', 'two');
    store('a', {value: 'newer'});
    await taken(form, () => form.result.current.undoLatestLocalDecision());
    expect(form.result.current.undoTarget?.fieldId).toBe('b');
    await act(async () => {expect(await form.result.current.undoLatestLocalDecision()).toBe(true);});
    form.type('after it');
    await saved(form, 'other', 'one', 'two', 'newer', null, 'after it');
  });

  it('Redo does the same', async () => {
    const form = open();
    form.type('one');
    await saved(form, 'one');
    await act(async () => {await form.result.current.undoLatestLocalDecision();});
    store('a', {value: 'newer'});
    await taken(form, () => form.result.current.redoLatestLocalDecision());
    expect(form.result.current).toMatchObject({canRedo: false, canUndo: false});
  });

  it.each([true, false])('Accept does the same, known or not that there was an answer (%s), and works the next time', async known => {
    if (known) store('a', {value: 'old'});
    const form = open();
    store('a', {value: 'newer'});
    await taken(form, () => form.result.current.acceptProposal(ai));
    await act(async () => {expect(await form.result.current.acceptProposal(ai)).toBe(true);});
    expect(answers()).toEqual([...(known ? ['old'] : []), 'newer', 'AI']);
  });
});

describe('a refetch around this tab\'s own writes', () => {
  it('a view read before the save does not bring the old answer back', async () => {
    store('a', {value: 'old'});
    const before = read();
    const form = open(before);
    form.type('typed');
    await saved(form, 'old', 'typed');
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
    await saved(form, 'old', 'typed', 'typed on');
  });

  it.each([
    ['a number', '5', 5],
    ['a number with its unit', {value: '5', unit: 'mg'}, 5],
    ['a cleared answer', null, null],
  ])('%s stored without its answer arriving is no conflict either', async (_what, typed, kept) => {
    store('a', {value: 3});
    const form = open();
    network = 'answer lost';
    form.type(typed);
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    network = 'up';
    await act(async () => {await form.result.current.saveNow();});
    expect(answers()).toEqual([3, kept]);
    expect(form.result.current.conflicted).toBe(false);
  });

  it.each([false, true])('typing on after a save whose answer was lost is no conflict (the run re-read: %s)', async reread => {
    const form = open();
    network = 'answer lost';
    form.type('5');
    await waitFor(() => expect(form.result.current.saveState).toBe('error'));
    network = 'up';
    if (reread) await form.refetch();
    form.type('52');
    await act(async () => {await form.result.current.saveNow();});
    expect(answers()).toEqual([5, 52]);
    expect(form.result.current.conflicted).toBe(false);
    form.type('7');
    store('a', {value: 'from tab B'});
    await act(async () => {await expect(form.result.current.saveNow()).rejects.toThrow();});
    expect(answers()).toEqual([5, 52, 'from tab B']);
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

it('an accept after the article moved on stops all saving, and that reads as not saved', async () => {
  const form = open();
  stage = 'consensus';
  await act(async () => {expect(await form.result.current.acceptProposal({id: 'p1', instanceId: 'i', fieldId: 'a', value: 'AI'})).toBe(false);});
  expect(form.result.current).toMatchObject({conflicted: true, saveState: 'error', error: extraction.reviewDecisionTooLate});
  expect(vi.mocked(toast.error).mock.calls).toEqual([[extraction.reviewDecisionTooLate]]);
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
    await saved(form, 'typed on');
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
