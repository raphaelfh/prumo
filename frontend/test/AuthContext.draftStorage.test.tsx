/** Another account signs in and this browser's storage refuses to write: nothing of the first account stays. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

const hoisted = vi.hoisted(() => ({listener: null as null | ((event: string, session: unknown) => void)}));

vi.mock('@/lib/auth/startOver', () => ({startOver: vi.fn()}));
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

describe('an account switch with storage that refuses to write', () => {
  it('still clears the cache and the typed text', async () => {
    const queryClient = new QueryClient();
    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <AuthProvider>{null}</AuthProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await act(async () => hoisted.listener?.('SIGNED_IN', {user: {id: 'u1'}}));
    keepStartText('p1', 'A private');
    queryClient.setQueryData(['rows'], 'of A');
    const real = localStorage.setItem;
    Object.defineProperty(localStorage, 'setItem', {
      configurable: true,
      writable: true,
      value: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    // Another store of this browser may still fail to write; the person's data goes first.
    await act(async () => {
      try {
        hoisted.listener?.('SIGNED_IN', {user: {id: 'u2'}});
      } catch {
        // what matters is what is left behind
      }
    });
    Object.defineProperty(localStorage, 'setItem', {configurable: true, writable: true, value: real});
    expect(startTextOf('p1')).toBe('');
    expect(queryClient.getQueryData(['rows'])).toBeUndefined();
  });
});
