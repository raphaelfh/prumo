/** What is typed in a protocol start box, or kept of a search strategy, is the person's; after sign-out (or another account) nobody else may find it. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

const hoisted = vi.hoisted(() => ({listener: null as null | ((event: string, session: unknown) => void)}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (callback: (event: string, session: unknown) => void) => {
        hoisted.listener = callback;
        return {data: {subscription: {unsubscribe: () => {}}}};
      },
      getSession: () => Promise.resolve({data: {session: null}, error: null}),
      signOut: () => Promise.resolve({error: null}),
    },
  },
}));

import {AuthProvider} from '@/contexts/AuthContext';
import {patchStrategyDraft, useStrategyDrafts} from '@/stores/strategyDrafts';
import {keepStartText, NEW_PROJECT, setArrival, startTextOf, takeArrival} from '@/stores/protocolStartText';

describe('the start-box text store and the account', () => {
  it('another account finds neither the text of a new project nor its arrival', async () => {
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AuthProvider>{null}</AuthProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await act(async () => hoisted.listener?.('SIGNED_IN', {user: {id: 'u1'}}));
    keepStartText(NEW_PROJECT, 'My next idea');
    keepStartText('p1', 'My idea');
    setArrival('p1', 'draft');
    await act(async () => hoisted.listener?.('SIGNED_IN', {user: {id: 'u2'}}));
    expect(startTextOf(NEW_PROJECT)).toBe('');
    expect(startTextOf('p1')).toBe('');
    expect(takeArrival('p1', 'draft')).toBe(false);
  });

  it('is empty after sign-out', async () => {
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AuthProvider>{null}</AuthProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    const session = {user: {id: 'u1'}};
    await act(async () => hoisted.listener?.('SIGNED_IN', session));
    keepStartText('p1', 'My idea');
    patchStrategyDraft('p1', {status: 'failed'});
    // The same account announced again (token refresh, tab focus) keeps what was typed.
    await act(async () => hoisted.listener?.('TOKEN_REFRESHED', session));
    await act(async () => hoisted.listener?.('SIGNED_IN', session));
    expect(startTextOf('p1')).toBe('My idea');
    expect(useStrategyDrafts.getState()).toHaveProperty('p1');
    // Another account does not find it.
    await act(async () => hoisted.listener?.('SIGNED_IN', {user: {id: 'u2'}}));
    expect(startTextOf('p1')).toBe('');
    expect(useStrategyDrafts.getState()).toEqual({});
    keepStartText('p1', 'Their idea');
    patchStrategyDraft('p1', {status: 'failed'});
    // A session that ends by itself keeps it for the same person; a sign-out they chose, here or in another tab, does not.
    await act(async () => hoisted.listener?.('SIGNED_OUT', null));
    expect(startTextOf('p1')).toBe('Their idea');
    await act(async () => {
      localStorage.setItem('prumo:signed-out', '1');
      hoisted.listener?.('SIGNED_OUT', null);
    });
    expect(startTextOf('p1')).toBe('');
    expect(useStrategyDrafts.getState()).toEqual({});
  });
});
