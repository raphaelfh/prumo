/** An article removed as a duplicate while its form is open takes no answer any more. */
import { type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import { runsKeys } from '@/hooks/runs/types';
import { useRunValues } from '@/hooks/runs/useRunValues';
import { useLeaveGuardStore } from '@/stores/leaveGuard';

import { makeRunView } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

settleRequestsBetweenTests();

const SAID = 'This article was removed as a duplicate, so it takes no answers: nothing typed here is saved. A manager can undo that in Duplicates.';
const refusal = () => HttpResponse.json({ok: false, error: {code: 'ARTICLE_REMOVED_DUPLICATE', message: 'From the server'}}, {status: 409});

let sent: number;
beforeEach(() => {
  sent = 0;
  vi.mocked(toast.error).mockClear();
  const refuse = () => {
    sent += 1;
    return refusal();
  };
  server.use(
    http.post('*/api/v1/runs/:run/decisions', refuse),
    http.post('*/api/v1/runs/:run/decisions/keep-published', refuse),
  );
});

function render() {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const reread = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const runDetail = makeRunView({run: {id: 'run'}});
  const view = renderHook(() => useRunValues({runDetail, currentUserId: 'me', enabled: true, debounceMs: 1}), {wrapper});
  return {...view, reread};
}

describe('an article removed as a duplicate', () => {
  it('says so once, never tries again, holds nobody back and reads the run again', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const view = render();
    act(() => view.result.current.updateValue('i', 'a', 'typed'));
    await waitFor(() => expect(view.result.current.saveState).toBe('error'));
    await act(async () => {await vi.advanceTimersByTimeAsync(120_000);});
    vi.useRealTimers();
    expect(sent).toBe(1);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAID);
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
    expect(view.reread).toHaveBeenCalledWith({queryKey: runsKeys.detail('run')});
  });

  it('stops Finish: what it waits for was not saved', async () => {
    const view = render();
    act(() => view.result.current.updateValue('i', 'a', 'typed'));
    await act(async () => {await expect(view.result.current.saveNow()).rejects.toThrow();});
  });

  it.each([
    ['accepting a suggestion', (v: ReturnType<typeof useRunValues>) => v.acceptProposal({instanceId: 'i', fieldId: 'a', id: 'p', value: 'x'})],
    ['keeping a published answer', (v: ReturnType<typeof useRunValues>) => v.keepPublished([{instanceId: 'i', fieldId: 'a'}])],
  ])('%s says the same', async (_name, step) => {
    const view = render();
    await act(async () => {await step(view.result.current);});
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAID);
    expect(view.reread).toHaveBeenCalledWith({queryKey: runsKeys.detail('run')});
  });
});
