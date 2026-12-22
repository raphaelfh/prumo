/** Text typed in a protocol start box is the person's; after sign-out (or another account) nobody else may find it. */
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
import {keepStartText, startTextOf} from '@/stores/protocolStartText';

describe('the start-box text store and the account', () => {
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
    await act(async () => hoisted.listener?.('TOKEN_REFRESHED', session));
    expect(startTextOf('p1')).toBe('My idea');
    await act(async () => hoisted.listener?.('SIGNED_OUT', null));
    expect(startTextOf('p1')).toBe('');
  });
});
