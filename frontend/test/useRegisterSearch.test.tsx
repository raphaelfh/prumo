import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useRegisterCheck, useRegisterWords, useRunRegister} from '@/hooks/search/useRegisterSearch';
import {screeningKeys} from '@/lib/query-keys/screening';
import {lostAnswer, serveRegister} from '@/test/helpers/searchHarness';

const PICK = {strategy_version: 1, concept_ids: ['c1']};
const TEXTS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];

function mount<T>(hook: () => T) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {...renderHook(hook, {wrapper}), client};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('useRegisterCheck', () => {
  it('posts the pick', async () => {
    const register = serveRegister();
    const {result} = mount(() => useRegisterCheck('p1'));
    act(() => result.current.mutate(PICK));
    await waitFor(() => expect(result.current.data?.count).toBe(1410));
    expect(register.checks).toEqual([PICK]);
  });
});

describe('useRegisterWords', () => {
  it('asks five a call, one call at a time, each word once', async () => {
    const register = serveRegister();
    const release = register.hold('words');
    const {result} = mount(() => useRegisterWords('p1'));
    act(() => result.current.ask([...TEXTS, 'one']));
    await waitFor(() => expect(register.asked).toHaveLength(1));
    await settle();
    expect(register.asked).toEqual([TEXTS.slice(0, 5)]);
    expect(result.current.asking).toBe(true);
    release();
    await waitFor(() => expect(result.current.asking).toBe(false));
    expect(register.asked).toEqual([TEXTS.slice(0, 5), TEXTS.slice(5)]);
    expect(result.current.countOf('seven')).toEqual({status: 'counted', count: 40});
  });

  it('asks nothing more once stopped, and nothing for a turn that is over', async () => {
    const register = serveRegister();
    const release = register.hold('words');
    const {result} = mount(() => useRegisterWords('p1'));
    let turn = 0;
    act(() => {
      turn = result.current.stop();
    });
    act(() => result.current.ask(TEXTS, turn));
    await waitFor(() => expect(register.asked).toHaveLength(1));
    act(() => void result.current.stop());
    act(() => result.current.ask(['late'], turn));
    release();
    await settle();
    expect(register.asked).toHaveLength(1);
    expect(result.current.asking).toBe(false);
  });

  it('asks nothing more once unmounted', async () => {
    const register = serveRegister();
    const release = register.hold('words');
    const {result, unmount} = mount(() => useRegisterWords('p1'));
    act(() => result.current.ask(TEXTS));
    await waitFor(() => expect(register.asked).toHaveLength(1));
    unmount();
    release();
    await settle();
    expect(register.asked).toHaveLength(1);
  });

  it.each(['not_counted', 'failed'] as const)('stops at a word %s and asks the rest only', async (status) => {
    const register = serveRegister();
    register.countOf = (text) => (text === 'two' ? {status, count: null} : {status: 'counted', count: 3});
    const {result} = mount(() => useRegisterWords('p1'));
    act(() => result.current.ask(TEXTS));
    await waitFor(() => expect(result.current.asking).toBe(false));
    expect(register.asked).toHaveLength(1);
    register.countOf = () => ({status: 'counted', count: 3});
    act(() => result.current.ask(TEXTS));
    await waitFor(() => expect(result.current.asking).toBe(false));
    expect(register.asked[1]).toEqual(['two', 'six', 'seven']);
  });

  it('keeps why a call failed, and stops', async () => {
    const register = serveRegister();
    register.wordsFail = lostAnswer;
    const {result} = mount(() => useRegisterWords('p1'));
    act(() => result.current.ask(TEXTS));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(register.asked).toHaveLength(1);
    expect(result.current.asking).toBe(false);
    act(() => void result.current.stop());
    expect(result.current.error).toBeNull();
  });
});

describe('useRunRegister', () => {
  it("sends the pick with the person's day, once, and reads the searches again", async () => {
    const register = serveRegister();
    const release = register.hold('run');
    const {result, client} = mount(() => useRunRegister('p1'));
    client.setQueryData(screeningKeys.searches('p1'), []);
    act(() => {
      result.current.mutate(PICK);
      result.current.mutate(PICK);
    });
    release();
    await waitFor(() => expect(result.current.data?.search_id).toBe('new'));
    expect(register.runs).toHaveLength(1);
    expect(register.runs[0]).toMatchObject(PICK);
    expect(register.runs[0].searched_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(client.getQueryState(screeningKeys.searches('p1'))?.isInvalidated).toBe(true);
  });
});
