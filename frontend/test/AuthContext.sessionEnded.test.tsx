/**
 * A session that ends by itself is said at sign-in, and the person comes back to the page they were on.
 * A sign-out they asked for says nothing, and neither does a first visit.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {MemoryRouter, Route, Routes, useLocation, useNavigationType} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

type Listener = (event: string, session: unknown) => void;
const SESSION = {user: {id: 'u1', email: 'ann@example.com'}};
const auth = vi.hoisted(() => ({tell: null as null | ((event: string, session: unknown) => void), stored: null as unknown, onTheWay: async (): Promise<void> => undefined}));

vi.mock('@/config/supabase-env', async (original) => ({...(await original<object>()), SUPABASE_STORAGE_KEY: 'sb-test'}));
vi.mock('@/lib/auth/startOver', () => ({startOver: vi.fn()}));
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
        await auth.onTheWay();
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

import {SignInAgain} from '@/components/auth/SignInAgain';
import {Dialog, DialogContent, DialogDescription, DialogTitle} from '@/components/ui/dialog';
import {ProtectedRoute} from '@/components/ProtectedRoute';
import {AuthProvider, useAuth} from '@/contexts/AuthContext';
import {t} from '@/lib/copy';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import Auth from '@/pages/Auth';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

const PLACE = '/projects/p1?tab=screening';
const ENDED = 'Your session ended. Sign in to go on.';

function Page() {
  const {signOut} = useAuth();
  const {pathname, search} = useLocation();
  const [typed, setTyped] = useState('');
  const [adding, setAdding] = useState(false);
  useLeaveGuard(typed !== '', () => false);
  return (
    <>
      <p>{`${pathname}${search}`}</p>
      <p data-testid="entries">{useNavigationType()}</p>
      <input aria-label="note" value={typed} onChange={(event) => setTyped(event.target.value)} />
      <button type="button" onClick={() => void signOut()}>
        leave
      </button>
      <button type="button" onClick={() => setAdding(true)}>
        open dialog
      </button>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogTitle>New section</DialogTitle>
          <DialogDescription>D</DialogDescription>
          <input aria-label="section" />
        </DialogContent>
      </Dialog>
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
            <SignInAgain />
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
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  auth.stored = SESSION;
  auth.onTheWay = async () => undefined;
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
    await waitFor(signInForm);
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it('says nothing on a first visit', async () => {
    auth.stored = null;
    await open();
    expect(signInForm()).toBeInTheDocument();
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });
});

describe('a session that ends while something is not saved', () => {
  const note = () => screen.queryByLabelText('note');
  const dialog = () => screen.queryByRole('alertdialog', {name: 'Sign in again to go on'});
  const end = (event = 'SIGNED_OUT', session: unknown = null) =>
    act(async () => {
      auth.stored = session;
      auth.tell?.(event, session);
    });
  /** Another tab: it writes the mark, and the browser tells this one. */
  const chooseInAnotherTab = () =>
    act(async () => {
      localStorage.setItem('prumo:signed-out', '1');
      window.dispatchEvent(new StorageEvent('storage', {key: 'prumo:signed-out', newValue: '1'}));
    });

  async function openAndType() {
    const user = await open();
    await user.type(note()!, 'half a sentence');
    return user;
  }

  it('keeps the page behind a sign-in of the same person, who goes on where they were', async () => {
    const user = await openAndType();
    const before = note();
    await end();
    expect(dialog()).toBeInTheDocument();
    // Out of reach: index.css takes it out of the page too.
    expect(screen.queryByRole('textbox', {name: 'note'})).toBeNull();
    expect(screen.getByLabelText('Email')).toHaveValue('ann@example.com');
    expect(screen.getByLabelText('Email')).toHaveAttribute('readonly');
    await user.keyboard('{Escape}');
    await end(); // told twice
    expect(dialog()).toBeInTheDocument();

    await user.type(screen.getByLabelText('Password'), 'Secret123');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(note()).toBe(before);
    expect(note()).toHaveValue('half a sentence');
  });

  it('a new password asked for in another tab gives the page back, and takes nobody away from it', async () => {
    await openAndType();
    const before = note();
    await end();
    await end('PASSWORD_RECOVERY', SESSION);
    expect(dialog()).toBeNull();
    expect(note()).toBe(before);
    expect(note()).toHaveValue('half a sentence');
    expect(screen.getByText(PLACE)).toBeInTheDocument();
  });

  it('keeps what is typed in a dialog too, though no page holds it', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', {name: 'open dialog'}));
    const name = screen.getByLabelText('section');
    await user.type(name, 'Outcomes');
    await end();
    expect(dialog()).toBeInTheDocument();
    await end('SIGNED_IN', SESSION);
    expect(screen.getByLabelText('section')).toBe(name);
    expect(name).toHaveValue('Outcomes');
  });

  it('a dialog with nothing typed in it holds nothing', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', {name: 'open dialog'}));
    await end();
    expect(dialog()).toBeNull();
    expect(signInForm()).toBeInTheDocument();
  });

  it('stores nothing that was typed', async () => {
    await openAndType();
    await end();
    expect(JSON.stringify({...localStorage}) + JSON.stringify({...sessionStorage})).not.toContain('half');
  });

  it('somebody else who signs in finds none of it', async () => {
    await openAndType();
    await end();
    await end('SIGNED_IN', {user: {id: 'u2', email: 'ben@example.com'}});
    expect(dialog()).toBeNull();
    expect(note()).toBeNull();
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
  });

  it('may be given up for another account', async () => {
    const user = await openAndType();
    await end();
    await user.click(screen.getByRole('button', {name: 'Lose it and use another account'}));
    expect(dialog()).toBeNull();
    expect(note()).toBeNull();
    expect(signInForm()).toBeInTheDocument();
  });

  it.each([
    ['before', async () => {
      await chooseInAnotherTab();
      await end();
    }],
    ['after', async () => {
      await end();
      await chooseInAnotherTab();
    }],
    ['before, and the session told again in between', async () => {
      await chooseInAnotherTab();
      await end('TOKEN_REFRESHED', SESSION);
      await end();
    }],
  ])('a sign-out chosen in another tab clears the page and says what was lost (heard %s the end)', async (_when, signOut) => {
    await openAndType();
    await signOut();
    expect(note()).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('What was not saved in this one is lost.');
  });

  it('a sign-out chosen in another tab with nothing to lose says no more than that the session ended', async () => {
    await open();
    await chooseInAnotherTab();
    await end();
    expect(screen.getByRole('status')).toHaveTextContent(ENDED);
  });

  it.each([
    ['', async () => undefined],
    [', also when the session is told again on the way', async () => auth.tell?.('TOKEN_REFRESHED', SESSION)],
  ])('a sign-out chosen here locks nothing%s', async (_what, onTheWay) => {
    auth.onTheWay = onTheWay;
    const user = await openAndType();
    await user.click(screen.getByRole('button', {name: 'leave'}));
    await waitFor(signInForm);
    expect(dialog()).toBeNull();
    expect(note()).toBeNull();
  });
});

it('the sign-in page gives its place in the history to the page it leads back to', async () => {
  const user = await open();
  act(() => auth.tell?.('SIGNED_OUT', null));
  await user.type(signInForm(), 'a@example.com');
  await user.type(screen.getByLabelText(t('auth', 'password')), 'Secret123');
  await user.click(screen.getByRole('button', {name: t('auth', 'signIn')}));
  expect(await screen.findByText(PLACE)).toBeInTheDocument();
  expect(screen.getByTestId('entries')).toHaveTextContent('REPLACE');
});
