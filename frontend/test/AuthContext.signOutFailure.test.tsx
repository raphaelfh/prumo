/**
 * auth-js removes the local session before it asks the server to end it, and reports a failed server
 * call as `{error}`. When the local session is already gone the person is signed out: the page goes
 * to `/auth` and nothing says "could not sign out". With the session still there it is a real failure.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render} from '@testing-library/react';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const hoisted = vi.hoisted(() => ({
  stored: null as unknown,
  signOutError: null as null | Error,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({data: {subscription: {unsubscribe: () => {}}}}),
      getSession: () => Promise.resolve({data: {session: hoisted.stored}, error: null}),
      signOut: () => Promise.resolve({error: hoisted.signOutError}),
    },
  },
}));

import {AuthProvider, useAuth} from '@/contexts/AuthContext';

async function mount() {
  const seen = {signOut: async (): Promise<void> => undefined, path: ''};
  function Probe() {
    'use no memo'; // hands the context to the test
    seen.signOut = useAuth().signOut;
    seen.path = useLocation().pathname;
    return null;
  }
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/projects/p1']}>
          <AuthProvider>
            <Probe />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return seen;
}

describe('AuthContext.signOut when the server call failed', () => {
  beforeEach(() => {
    hoisted.stored = null;
    hoisted.signOutError = new Error('network');
  });

  it('signs the person out when the local session is already gone', async () => {
    const seen = await mount();
    await act(async () => {
      await expect(seen.signOut()).resolves.toBeUndefined();
    });
    expect(seen.path).toBe('/auth');
  });

  it('still fails, and stays, while the local session remains', async () => {
    hoisted.stored = {user: {id: 'u1'}};
    const seen = await mount();
    await act(async () => {
      await expect(seen.signOut()).rejects.toThrow('network');
    });
    expect(seen.path).toBe('/projects/p1');
  });
});
