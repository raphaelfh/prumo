/** Leaving a run with an answer that is not saved: the page's side of the leave guard. */
import { type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/mocks/server';
import { useRunValues } from '@/hooks/runs/useRunValues';
import { useLeaveGuardStore } from '@/stores/leaveGuard';
import type { components } from '@/types/api/schema';

import { makeDecision, makeRunView, section, textField } from '../helpers/runScreenFixtures';
import { settleRequestsBetweenTests } from '../helpers/settleRequests';

vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))}}}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

settleRequestsBetweenTests();

const pages = () => useLeaveGuardStore.getState().pages;
let fail: boolean;
beforeEach(() => {
  fail = false;
  let saved = 0;
  server.use(
    http.get('*/api/v1/runs/:run/view', () => HttpResponse.json({ok: true, data: {run: {id: 'run', stage: 'extract'}, decisions: []}})),
    http.post('*/api/v1/runs/:run/decisions', async ({request}) => {
      if (fail) return HttpResponse.json({ok: false, error: {code: 'FAILED', message: 'Save failed'}}, {status: 500});
      const body = await request.json() as components['schemas']['CreateDecisionRequest'];
      saved += 1;
      return HttpResponse.json({ok: true, data: makeDecision({id: `d${saved}`, run_id: 'run', instance_id: 'i', field_id: body.field_id, reviewer_id: 'me', value: body.value!})});
    }),
  );
});

function setup(kind: 'extraction' | 'quality_assessment' = 'extraction') {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const runDetail = makeRunView({run: {id: 'run', kind}, entity_types: [section({id: 's', fields: [textField('a', 'A')]})]});
  const {result} = renderHook(() => useRunValues({runDetail, currentUserId: 'me', enabled: true, debounceMs: 60000}), {wrapper});
  return {
    edit: (value: string) => act(() => result.current.updateValue('i', 'a', value)),
    save: () => act(async () => {await result.current.saveNow().catch(() => undefined);}),
  };
}

describe('leaving with an edit that is not saved', () => {
  it.each(['extraction', 'quality_assessment'] as const)('the guard is on from the failure until a save succeeds (%s)', async kind => {
    fail = true;
    const {edit, save} = setup(kind);
    edit('typed');
    await save();
    expect(pages().map((page) => page.stays('/projects/p1/extraction/other'))).toEqual([false]);
    expect(pages()[0].savesItself()).toBe(false);
    fail = false;
    await save();
    expect(pages()).toEqual([]);
  });

  it('an answer typed a moment ago is waited for, and asked about only once its save failed', async () => {
    const {edit} = setup();
    edit('typed');
    const [page] = pages();
    expect(page.savesItself()).toBe(true);
    fail = true;
    await act(async () => {expect(await page.save()).toBe('failed');});
    expect(pages()).toEqual([page]);
    expect(page.savesItself()).toBe(false);
  });

  it('Save and leave tries the save again', async () => {
    fail = true;
    const {edit, save} = setup();
    edit('typed');
    await save();
    const [page] = pages();
    await act(async () => {expect(await page.save()).toBe('failed');});
    expect(pages()).toEqual([page]);
    fail = false;
    await act(async () => {expect(await page.save()).toBe('saved');});
    expect(pages()).toEqual([]);
  });
});
