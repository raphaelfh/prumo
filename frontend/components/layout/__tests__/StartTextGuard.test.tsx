/**
 * Start-box text outlives the Protocol page, so the two exits that would lose it (signing out and
 * closing the tab) ask from every page. Moving inside the app never asks for it.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const hoisted = vi.hoisted(() => ({listener: null as null | ((event: string, session: unknown) => void)}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (callback: (event: string, session: unknown) => void) => {
        hoisted.listener = callback;
        return {data: {subscription: {unsubscribe: () => {}}}};
      },
      getSession: () => Promise.resolve({data: {session: null}, error: null}),
      signOut: async () => {
        hoisted.listener?.('SIGNED_OUT', null);
        return {error: null};
      },
    },
  },
}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {StartTextGuard} from '@/components/layout/StartTextGuard';
import {AuthProvider, useAuth} from '@/contexts/AuthContext';
import {useGuardedAction, useGuardedNavigate, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {clearAllStartText, keepStartText, startTextOf, useStartTextStore} from '@/stores/protocolStartText';

function Page({edits = false}: {edits?: boolean}) {
  'use no memo'; // a stand-in for a page with unsaved edits
  useLeaveGuard(edits, () => false);
  const guarded = useGuardedAction();
  const go = useGuardedNavigate();
  const {signOut} = useAuth();
  return (
    <>
      <button type="button" onClick={() => guarded(() => void signOut())}>
        sign out
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=screening')}>
        move
      </button>
      <Where />
    </>
  );
}
const Where = () => <span data-testid="where">{useLocation().pathname + useLocation().search}</span>;

async function mount(edits = false) {
  const text = Object.fromEntries(Object.entries(useStartTextStore.getState().texts));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
        <AuthProvider>
          <StartTextGuard />
          <Page edits={edits} />
          <LeaveGuardDialog />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await act(async () => undefined); // the boot's own session read settles first
  // Signed in as someone; a sign-in announced after this would be another account and clear the text.
  await act(async () => hoisted.listener?.('SIGNED_IN', {user: {id: 'u1'}}));
  for (const [id, value] of Object.entries(text)) keepStartText(id, value);
}

const closing = () => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => clearAllStartText());

describe('start-box text, from a page that is not the Protocol page', () => {
  it('asks before signing out, and "Keep editing" keeps the text', async () => {
    keepStartText('p1', 'Do statins help?');
    await mount();
    await userEvent.click(screen.getByRole('button', {name: 'sign out'}));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('text you started for a protocol');
    await userEvent.click(screen.getByRole('button', {name: 'Keep editing'}));
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('"Leave without saving" signs out and the store is empty', async () => {
    keepStartText('p1', 'Do statins help?');
    await mount();
    await userEvent.click(screen.getByRole('button', {name: 'sign out'}));
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    await vi.waitFor(() => expect(startTextOf('p1')).toBe(''));
    expect(screen.getByTestId('where')).toHaveTextContent('/auth');
  });

  it('asks nothing without text, and blank text is not text', async () => {
    keepStartText('p1', '   ');
    await mount();
    expect(closing()).toBe(false);
    await userEvent.click(screen.getByRole('button', {name: 'sign out'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await vi.waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/auth'));
  });

  it('moving inside the app asks nothing', async () => {
    keepStartText('p1', 'Do statins help?');
    await mount();
    await userEvent.click(screen.getByRole('button', {name: 'move'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent('tab=screening');
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('arms the tab-close warning while any project holds text, and only then', async () => {
    await mount();
    expect(closing()).toBe(false);
    act(() => keepStartText('p2', 'Another project'));
    expect(closing()).toBe(true);
    act(() => clearAllStartText());
    expect(closing()).toBe(false);
  });

  it('edits and text together ask once', async () => {
    keepStartText('p1', 'Do statins help?');
    await mount(true);
    await userEvent.click(screen.getByRole('button', {name: 'sign out'}));
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', {name: 'Leave without saving'}));
    await vi.waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/auth'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
