/** An entry removed while the form is open takes its answers along. */
import { type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import type { ReviewerDecisionResponse, RunViewResponse } from '@/hooks/runs/types';
import { runsKeys } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';
import { useLeaveGuardStore } from '@/stores/leaveGuard';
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
  vi.mocked(toast.error).mockClear();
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

const SAID = ['Someone in your team removed the entry “Model Y”. Your answers in it were removed too.', {duration: Infinity}];

let queryClient: QueryClient;
function render(initial: RunViewResponse) {
  queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook(({runDetail, currentUserId}) => useRunValues({runDetail, currentUserId, enabled: true, debounceMs: 60000}),
    {wrapper, initialProps: {runDetail: initial, currentUserId: 'me'}});
}

describe('an entry removed from the run', () => {
  const viewOf = (...ids: string[]) => makeRunView({run: {id: 'run'}, instances: ids.map(id => ({id, label: 'Model Y'})) as unknown as RunViewResponse['instances']});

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

  describe('by somebody else, while an answer in it is on its way', () => {
    const removed = () => server.use(http.post('*/api/v1/runs/:run/decisions', () =>
      HttpResponse.json({ok: false, error: {code: 'ENTRY_REMOVED', message: 'From the server'}}, {status: 409})));

    it('says it once, reads the run again and holds nobody back', async () => {
      const view = render(viewOf('i', 'kept'));
      const reread = vi.spyOn(queryClient, 'invalidateQueries');
      removed();
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      act(() => view.result.current.updateValue('i', 'b', 'two'));
      await act(async () => {await view.result.current.saveNow();});
      // Two answers in one entry share one toast.
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
      expect(reread).toHaveBeenCalledWith({queryKey: runsKeys.detail('run')});
      expect(view.result.current).toMatchObject({error: null, conflicted: false});
      expect(useLeaveGuardStore.getState().pages).toEqual([]);
    });

    it('accepting a suggestion in it leaves no error behind either', async () => {
      const view = render(viewOf('i', 'kept'));
      removed();
      await act(async () => {await view.result.current.acceptProposal({instanceId: 'i', fieldId: 'a', id: 'p', value: 'x'});});
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
      expect(view.result.current.error).toBeNull();
    });
  });

  describe('by somebody else, seen when the run is read again', () => {
    const gone = (view: ReturnType<typeof render>, next = viewOf('kept')) => view.rerender({currentUserId: 'me', runDetail: next});

    it('says that an answer still waiting to be saved is lost, once for the entry', async () => {
      const view = render(viewOf('i', 'kept'));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      act(() => view.result.current.updateValue('i', 'b', 'two'));
      gone(view);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
      await act(async () => {await view.result.current.saveNow();});
      expect(requests).toEqual([]);
      expect(toast.error).toHaveBeenCalledOnce();
    });

    it('says so for an answer whose save had failed, and then holds nobody back', async () => {
      const view = render(viewOf('i', 'kept'));
      server.use(http.post('*/api/v1/runs/:run/decisions', () => HttpResponse.json({ok: false, error: {code: 'X', message: 'down'}}, {status: 503})));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      await act(async () => {await view.result.current.saveNow().catch(() => undefined);});
      expect(view.result.current.saveState).toBe('error');
      vi.mocked(toast.error).mockClear();
      gone(view);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
      await act(async () => {await view.result.current.saveNow();});
      expect(view.result.current).toMatchObject({error: null, saveState: 'idle'});
      expect(useLeaveGuardStore.getState().pages).toEqual([]);
    });

    it('says it once when a refused save told it already', async () => {
      const view = render(viewOf('i', 'kept'));
      server.use(http.post('*/api/v1/runs/:run/decisions', () =>
        HttpResponse.json({ok: false, error: {code: 'ENTRY_REMOVED', message: 'From the server'}}, {status: 409})));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      await act(async () => {await view.result.current.saveNow();});
      act(() => view.result.current.updateValue('i', 'b', 'typed since'));
      gone(view);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
    });

    it('says it once when the refusal comes after the run was read again', async () => {
      const view = render(viewOf('i', 'kept'));
      let refuse: () => void = () => {};
      const asked = new Promise<void>(reached => server.use(http.post('*/api/v1/runs/:run/decisions', async () => {
        const held = new Promise<void>(go => {refuse = go;});
        reached();
        await held;
        return HttpResponse.json({ok: false, error: {code: 'ENTRY_REMOVED', message: 'From the server'}}, {status: 409});
      })));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      let saving: Promise<void> = Promise.resolve();
      act(() => {saving = view.result.current.saveNow();});
      await act(() => asked);
      gone(view);
      await act(async () => {refuse(); await saving;});
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
    });

    it('speaks once for an entry and the sections inside it', async () => {
      const nested = (...instances: object[]) => makeRunView({run: {id: 'run'},
        entity_types: [{id: 'models', cardinality: 'many', fields: []}, {id: 'sample', cardinality: 'one', fields: []}] as unknown as RunViewResponse['entity_types'],
        instances: instances as unknown as RunViewResponse['instances']});
      const model = {id: 'm', label: 'Model Y', entity_type_id: 'models', parent_instance_id: null};
      const inModel = (id: string) => ({id, label: 'Sample', entity_type_id: 'sample', parent_instance_id: 'm'});
      const type = (view: ReturnType<typeof render>) => {
        for (const id of ['m', 's1', 's2']) act(() => view.result.current.updateValue(id, 'a', 'typed'));
      };
      const seen = render(nested(model, inModel('s1'), inModel('s2')));
      type(seen);
      gone(seen, nested());
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);

      vi.mocked(toast.error).mockClear();
      const refused = render(nested(model, inModel('s1'), inModel('s2')));
      server.use(http.post('*/api/v1/runs/:run/decisions', () =>
        HttpResponse.json({ok: false, error: {code: 'ENTRY_REMOVED', message: 'From the server'}}, {status: 409})));
      type(refused);
      await act(async () => {await refused.result.current.saveNow();});
      gone(refused, nested());
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
    });

    it('says that stored answers went with it, also to somebody who works elsewhere on the page', async () => {
      const view = render(viewOf('i', 'kept'));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      await act(async () => {await view.result.current.saveNow();});
      act(() => view.result.current.updateValue('kept', 'a', 'unsaved elsewhere'));
      gone(view);
      expect(view.result.current.values).toEqual({kept_a: 'unsaved elsewhere'});
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
    });

    it('says so when the person comes back from another article, once', () => {
      const view = render(viewOf('i', 'kept'));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      const other = makeRunView({run: {id: 'other'}, instances: [{id: 'o', label: 'Model Z'}] as unknown as RunViewResponse['instances']});
      gone(view, other);
      expect(toast.error).not.toHaveBeenCalled();
      gone(view);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
      gone(view, other);
      gone(view);
      expect(toast.error).toHaveBeenCalledOnce();
    });

    it('says nothing of an entry without an answer of theirs', () => {
      const view = render(viewOf('empty', 'kept'));
      act(() => view.result.current.updateValue('empty', 'a', 'typed'));
      act(() => view.result.current.updateValue('empty', 'a', ''));
      gone(view);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('an entry without a name is told too', () => {
      const view = render(viewOf('kept', 'i'));
      act(() => view.result.current.updateValue('n', 'a', 'typed'));
      const unnamed = makeRunView({run: {id: 'run'}, instances: [{id: 'n', label: ' '}, {id: 'kept'}] as unknown as RunViewResponse['instances']});
      gone(view, unnamed);
      gone(view);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Someone in your team removed an entry. Your answers in it were removed too.', {duration: Infinity});
    });
  });

  describe('by the person', () => {
    it('says nothing, whatever was unsaved in it', () => {
      const view = render(viewOf('i', 'kept'));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      act(() => {view.result.current.leaveEntries(['i']);});
      view.rerender({currentUserId: 'me', runDetail: viewOf('kept')});
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('speaks again when the removal was refused and somebody else removes it later', () => {
      const view = render(viewOf('i', 'kept'));
      act(() => view.result.current.updateValue('i', 'a', 'one'));
      act(() => view.result.current.leaveEntries(['i'])());
      view.rerender({currentUserId: 'me', runDetail: viewOf('kept')});
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(...SAID);
    });
  });
});
