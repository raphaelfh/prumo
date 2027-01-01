/**
 * auth-js reports a sign-out that failed as `{error}`. Whether the person is signed out here is told by what
 * is stored, not by getSession(): without a connection that answers "none" for a stored session that expired.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render} from '@testing-library/react';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const hoisted = vi.hoisted(() => ({
  session: null as unknown,
  signOutError: null as null | Error,
}));

vi.mock('@/config/supabase-env', async (original) => ({...(await original<object>()), SUPABASE_STORAGE_KEY: 'sb-test'}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({data: {subscription: {unsubscribe: () => {}}}}),
      getSession: () => Promise.resolve({data: {session: hoisted.session}, error: null}),
      signOut: () => Promise.resolve({error: hoisted.signOutError}),
    },
  },
}));

import {AuthProvider, useAuth} from '@/contexts/AuthContext';
import {isSignOutChosen} from '@/lib/auth/signOutMark';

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
    localStorage.clear();
    hoisted.session = {user: {id: 'u1'}};
    hoisted.signOutError = new Error('network');
  });

  it('signs the person out when the local session is already gone', async () => {
    const seen = await mount();
    await act(async () => {
      await expect(seen.signOut()).resolves.toBeUndefined();
    });
    expect(seen.path).toBe('/auth');
  });

  it.each([
    ['is read', {user: {id: 'u1'}}],
    ['has expired and cannot be renewed', null],
  ])('fails, says so and stays while a session is stored here that %s', async (_what, session) => {
    const seen = await mount();
    localStorage.setItem('sb-test', '{}');
    hoisted.session = session;
    await act(async () => {
      await expect(seen.signOut()).rejects.toThrow('network');
    });
    expect(seen.path).toBe('/projects/p1');
    // It was not done, so no tab may take a later end of the session for a chosen one.
    expect(isSignOutChosen()).toBe(false);
  });
});
