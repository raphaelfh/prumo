/**
 * One open page belongs to one person. What it sends is signed by that person or not sent, and when somebody
 * else signs in the app starts over for them.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

type Told = (event: string, session: unknown) => void;
const auth = vi.hoisted(() => ({tell: null as null | ((event: string, session: unknown) => void), stored: null as unknown}));

vi.mock('@/lib/auth/startOver', () => ({startOver: vi.fn()}));
vi.mock('@/config/supabase-env', async (original) => ({
  ...(await original<object>()),
  IS_LOCAL_SUPABASE: true,
  SUPABASE_EXPECTED_ISSUER: '',
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (listener: Told) => {
        auth.tell = listener;
        return {data: {subscription: {unsubscribe: () => {}}}};
      },
      getSession: async () => ({data: {session: auth.stored}, error: null}),
      signOut: async () => ({error: null}),
    },
  },
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {SignInAgain} from '@/components/auth/SignInAgain';
import {ProtectedRoute} from '@/components/ProtectedRoute';
import {AuthProvider, useAuth} from '@/contexts/AuthContext';
import {useRunValues} from '@/hooks/runs/useRunValues';
import {startOver} from '@/lib/auth/startOver';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {makeRunView} from '@/test/helpers/runScreenFixtures';
import {tokenOf} from '@/test/helpers/session';


const sessionOf = (id: string) => ({access_token: tokenOf(id), user: {id, email: `${id}@example.com`}});
const ANN = sessionOf('ann');
const BEN = sessionOf('ben');

const RUN = makeRunView({run: {id: 'run-1', stage: 'extract'}});

function Form() {
  const {user} = useAuth();
  const {values, updateValue} = useRunValues({runDetail: RUN, currentUserId: user?.id ?? null, enabled: true, debounceMs: 40});
  return (
    <input
      aria-label="country"
      value={String(values['i1_f1'] ?? '')}
      onChange={(event) => updateValue('i1', 'f1', event.target.value)}
    />
  );
}

const fetchMock = vi.fn<typeof fetch>();
const sent = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/decisions'))
    .map(([, init]) => new Headers(init?.headers).get('Authorization'));
const answerStored = async () =>
  Response.json({ok: true, data: {id: 'd1', run_id: 'run-1', instance_id: 'i1', field_id: 'f1', reviewer_id: 'ann',
    decision: 'edit', value: {value: 'Chile'}, proposal_record_id: null, created_at: '2026-01-01T00:00:00Z'}});

const tell = (event: string, session: unknown) =>
  act(async () => {
    auth.stored = session;
    auth.tell?.(event, session);
  });
const settle = (ms = 150) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

/** Ann's answer waits for a connection, and her session ends. */
async function lockedWithAnAnswer() {
  fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
        <MemoryRouter initialEntries={['/run']}>
          <AuthProvider>
            <Routes>
              <Route path="/auth" element={<p>sign-in page</p>} />
              <Route path="*" element={<ProtectedRoute><Form /></ProtectedRoute>} />
            </Routes>
            <SignInAgain />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await userEvent.type(screen.getByLabelText('country'), 'Chile');
  await waitFor(() => expect(sent().length).toBeGreaterThan(0));
  await tell('SIGNED_OUT', null);
  expect(screen.getByRole('alertdialog', {name: 'Sign in again to go on'})).toBeInTheDocument();
  fetchMock.mockReset().mockImplementation(answerStored);
}

beforeEach(() => {
  localStorage.clear();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  auth.stored = ANN;
  fetchMock.mockReset();
  vi.mocked(startOver).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('an answer that waits when the session ends', () => {
  it('is saved once when the same person is back', async () => {
    await lockedWithAnAnswer();
    await tell('SIGNED_IN', ANN);
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(sent()).toEqual([`Bearer ${ANN.access_token}`]));
    await settle();
    expect(sent()).toHaveLength(1);
    expect(screen.getByLabelText('country')).toHaveValue('Chile');
    expect(startOver).not.toHaveBeenCalled();
  });

  it('is not sent when somebody else signs in, and the app starts over for them', async () => {
    await lockedWithAnAnswer();
    await tell('SIGNED_IN', BEN);
    await settle();
    expect(sent()).toEqual([]);
    expect(screen.queryByLabelText('country')).toBeNull();
    expect(startOver).toHaveBeenCalledOnce();
  });

  it('is not sent in the moment before this page hears of the other person', async () => {
    await lockedWithAnAnswer();
    auth.stored = BEN;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(sent()).toEqual([]);
  });
});

it('somebody else who signs in after a sign-out gets a fresh app too; the same person does not need one', async () => {
  await lockedWithAnAnswer();
  localStorage.setItem('prumo:signed-out', '1');
  await tell('SIGNED_OUT', null);
  expect(screen.getByText('sign-in page')).toBeInTheDocument();
  await tell('SIGNED_IN', ANN);
  expect(startOver).not.toHaveBeenCalled();
  await tell('SIGNED_OUT', null);
  await tell('SIGNED_IN', BEN);
  expect(startOver).toHaveBeenCalledOnce();
});
