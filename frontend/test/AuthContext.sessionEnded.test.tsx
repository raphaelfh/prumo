/**
 * A session that ends by itself is said at sign-in, and the person comes back to the page they were on.
 * A sign-out they asked for says nothing, and neither does a first visit.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

type Listener = (event: string, session: unknown) => void;
const SESSION = {user: {id: 'u1'}};
const auth = vi.hoisted(() => ({tell: null as null | ((event: string, session: unknown) => void), stored: null as unknown}));

vi.mock('@/config/supabase-env', async (original) => ({...(await original<object>()), SUPABASE_STORAGE_KEY: 'sb-test'}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (listener: Listener) => {
        auth.tell = listener;
        return {data: {subscription: {unsubscribe: () => {}}}};
      },
      getSession: async () => ({data: {session: auth.stored}, error: null}),
      // auth-js tells its listeners before it answers.
      signOut: async () => {
        auth.stored = null;
        auth.tell?.('SIGNED_OUT', null);
        return {error: null};
      },
      signInWithPassword: async () => {
        auth.stored = SESSION;
        auth.tell?.('SIGNED_IN', SESSION);
        return {error: null};
      },
    },
  },
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {ProtectedRoute} from '@/components/ProtectedRoute';
import {AuthProvider, useAuth} from '@/contexts/AuthContext';
import {t} from '@/lib/copy';
import Auth from '@/pages/Auth';

const PLACE = '/projects/p1?tab=screening';
const ENDED = 'Your session ended. Sign in to go on.';

function Page() {
  const {signOut} = useAuth();
  const {pathname, search} = useLocation();
  return (
    <>
      <p>{`${pathname}${search}`}</p>
      <button type="button" onClick={() => void signOut()}>
        leave
      </button>
    </>
  );
}

async function open() {
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[PLACE]}>
          <AuthProvider>
            <Routes>
              <Route path="/auth" element={<Auth />} />
              <Route path="*" element={<ProtectedRoute><Page /></ProtectedRoute>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return userEvent.setup();
}

const signInForm = () => screen.getByLabelText(t('auth', 'email'));

beforeEach(() => {
  localStorage.clear();
  auth.stored = SESSION;
});

describe('at sign-in', () => {
  it('says that the session ended, and leads back to the same page', async () => {
    const user = await open();
    expect(screen.getByText(PLACE)).toBeInTheDocument();
    auth.stored = null;
    act(() => auth.tell?.('SIGNED_OUT', null));

    expect(screen.getByRole('status')).toHaveTextContent(ENDED);
    await user.type(signInForm(), 'a@example.com');
    await user.type(screen.getByLabelText(t('auth', 'password')), 'Secret123');
    await user.click(screen.getByRole('button', {name: t('auth', 'signIn')}));
    expect(await screen.findByText(PLACE)).toBeInTheDocument();
  });

  it('says it too when the stored session had ended before the app was opened', async () => {
    localStorage.setItem('sb-test', '{}');
    auth.stored = null;
    await open();
    expect(screen.getByRole('status')).toHaveTextContent(ENDED);
  });

  it('says nothing after a sign-out the person asked for', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', {name: 'leave'}));
    expect(signInForm()).toBeInTheDocument();
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it('says nothing on a first visit', async () => {
    auth.stored = null;
    await open();
    expect(signInForm()).toBeInTheDocument();
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });
});
