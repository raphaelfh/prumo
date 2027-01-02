/**
 * "Connect AI agent" in the protocol header: where the bar draws it, who gets it, how the address
 * opens it and where the focus goes when it closes.
 */
import {focusManager, onlineManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useNavigationType, useSearchParams} from 'react-router';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {protocolReadWith, createProtocolServer, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import type {ProtocolFieldKey, ProtocolRead} from '@/lib/protocol/fields';
import type {OAuthConnectionRead} from '@/services/oauthConnectionsService';
import {clearStartText} from '@/stores/protocolStartText';

const CONNECTIONS = '*/api/v1/me/oauth-connections';
const PAGE = '/projects/p1?tab=protocol';
const CONNECT = 'Connect AI agent';
const CONNECTED = 'AI agent connected';

const row = (over: Partial<OAuthConnectionRead> = {}): OAuthConnectionRead => ({
  id: 'c1',
  client_name: 'Claude',
  scope: 'read_write',
  ai_run: false,
  status: 'active',
  created_at: '2026-12-01T10:00:00Z',
  last_used_at: null,
  expires_at: '2027-03-01T10:00:00Z',
  ...over,
});

/** A read with five needed fields open. */
function fiveLeft(): ProtocolRead {
  const keys = protocolReadWith({}).needs.map((need) => need.key as ProtocolFieldKey);
  return protocolReadWith(Object.fromEntries(keys.slice(5).map((key) => [key, sampleValue(key)])));
}
const reader = (): ProtocolRead => ({...fiveLeft(), can_edit: false});
/** An empty protocol: a manager gets the start box. */
const empty = (version: number | null = null): ProtocolRead => protocolReadWith({}, {is_empty: true, is_unstarted: true, version});

/** Returns how many times the connections have been asked for. */
function connections(rows: OAuthConnectionRead[] | 'fail' = []) {
  let calls = 0;
  server.use(
    http.get(CONNECTIONS, () => {
      calls += 1;
      return rows === 'fail'
        ? HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500})
        : HttpResponse.json({ok: true, data: rows});
    }),
  );
  return () => calls;
}

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
function Where() {
  return (
    <div data-testid="where" data-nav={useNavigationType()}>
      {useLocation().search}
    </div>
  );
}
/** A control outside the header that opens the dialog by the address, as the start box will. */
function Elsewhere() {
  const [, setSearchParams] = useSearchParams();
  return (
    <button
      type="button"
      onClick={() =>
        setSearchParams((params) => {
          const next = new URLSearchParams(params);
          next.set('connect', 'agent');
          return next;
        })
      }>
      elsewhere
    </button>
  );
}

async function mount({read = fiveLeft(), path = PAGE}: {read?: ProtocolRead; path?: string} = {}) {
  server.use(...createProtocolServer({}).handlers);
  server.use(http.get('*/api/v1/projects/p1/protocol', () => HttpResponse.json({ok: true, data: read})));
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, refetchOnWindowFocus: false}}});
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage projectId="p1" projectName="Heart study" />
          <Elsewhere />
          <Where />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByLabelText(/^(Title|Your question or idea)$/);
  /** Every read the page asked for has its answer. */
  return {answered: () => waitFor(() => expect(queryClient.isFetching()).toBe(0))};
}

/** jsdom has no container queries: this stands for the width at which the bar hides its buttons. */
function foldBar() {
  const style = document.createElement('style');
  style.textContent = '.hidden { display: none; }';
  document.head.append(style);
  onTestFinished(() => style.remove());
}

const slot = () => within(screen.getByTestId('slot'));
const where = () => screen.getByTestId('where');
const more = () => slot().getByRole('button', {name: 'More actions'});
const connectButton = () => slot().getByRole('button', {name: CONNECT});
const heading = () => screen.queryByRole('heading', {name: CONNECT});
const openMenu = async () => {
  await userEvent.click(more());
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
};
/** Past the focus moves that a closing menu or dialog runs on a timeout. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
async function close() {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await settle();
}

beforeEach(() => {
  clearStartText('p1');
  connections();
});

describe('ProtocolHeaderActions: Connect AI agent', () => {
  it('a manager opens it from the button', async () => {
    await mount();
    await userEvent.click(connectButton());
    expect(heading()).toBeInTheDocument();
    expect(where()).toHaveTextContent('connect=agent');
  });

  it('a manager opens it from the menu when the bar has folded the button', async () => {
    foldBar();
    await mount();
    expect(slot().queryByRole('button', {name: CONNECT})).toBeNull();
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', {name: CONNECT}));
    expect(await screen.findByRole('heading', {name: CONNECT})).toBeInTheDocument();
  });

  it('is offered once: not in the menu while the button is drawn', async () => {
    await mount();
    expect(connectButton()).toBeInTheDocument();
    await userEvent.click(more());
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('folded, the menu reads: missing total, Connect, Mark as final, Versions', async () => {
    foldBar();
    await mount();
    expect(await openMenu()).toEqual(['5 left', CONNECT, 'Mark as final', 'Versions v3']);
  });

  const versionsButton = () => slot().getByRole('button', {name: 'Versions v3'});

  /** An empty protocol cannot be marked, so nothing of the final mark takes room in the bar. */
  const unmarked = (): ProtocolRead => empty(3);

  it('Connect and Versions are buttons from 440, with words from 824', async () => {
    await mount({read: unmarked()});
    for (const [button, words] of [[connectButton(), CONNECT], [versionsButton(), 'Versions v3']] as const) {
      expect(button).toHaveClass('hidden', '@[27.5rem]/headerbar:inline-flex');
      expect(within(button).getByText(words)).toHaveClass('sr-only', '@[51.5rem]/headerbar:not-sr-only');
      // Alone, the icon is centred: its margin comes with the words.
      expect(button.querySelector('svg')).toHaveClass('@[51.5rem]/headerbar:mr-1.5');
      expect(button.querySelector('svg')).not.toHaveClass('mr-1.5');
      expect(button).toHaveAttribute('title', words);
      // The words are the name; a label would only repeat them.
      expect(button).not.toHaveAttribute('aria-label');
    }
  });

  it('a member who has no Connect gets Versions at the same widths', async () => {
    await mount({read: reader()});
    expect(versionsButton()).toHaveClass('hidden', '@[27.5rem]/headerbar:inline-flex');
  });

  it('Save has its word from 740 and keeps its name under that', async () => {
    await mount({read: unmarked()});
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    fireEvent.change(await screen.findByLabelText('Title'), {target: {value: 'Unsaved title'}});
    const save = slot().getByRole('button', {name: 'Save'});
    expect(save).toHaveAttribute('title', 'Save');
    expect(within(save).getByText('Save')).toHaveClass('sr-only', '@[46.25rem]/headerbar:not-sr-only');
    expect(save.querySelector('svg')).toHaveClass('@[46.25rem]/headerbar:mr-1.5');
  });

  it('a member who is not a manager sees nothing, asks the server nothing and cannot open it by link', async () => {
    const calls = connections([row()]);
    foldBar();
    await mount({read: reader(), path: `${PAGE}&connect=agent`});
    await settle();

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(slot().queryByRole('button', {name: /Connect/})).toBeNull();
    expect(await openMenu()).not.toContain(CONNECT);
    expect(calls()).toBe(0);
  });

  it.each([
    ['without a version', empty(), ['Connect AI agent']],
    ['with a version', empty(3), ['Connect AI agent', 'Versions v3']],
  ])('is there while the start box shows, %s, folded too', async (_name, read, items) => {
    foldBar();
    await mount({read});
    expect(await openMenu()).toEqual(items);
  });

  it.each([
    ['without a version', empty()],
    ['with a version', empty(3)],
  ])('on the start box %s, More actions goes where it would open empty', async (_name, read) => {
    await mount({read});
    expect(connectButton()).toBeInTheDocument();
    expect(more()).toHaveClass('@[27.5rem]/headerbar:hidden');
  });

  it.each([
    ['can edit', [row()], CONNECTED],
    ['can only read', [row({scope: 'read'})], CONNECT],
    ['has expired', [row({status: 'expired'})], CONNECT],
    ['cannot be read', 'fail' as const, CONNECT],
  ])('reads Connected only when a connection can edit: it %s', async (_name, rows, label) => {
    const calls = connections(rows);
    const {answered} = await mount();
    await waitFor(() => expect(calls()).toBeGreaterThan(0));
    await answered();
    expect(await slot().findByRole('button', {name: label})).toBeInTheDocument();
  });

  it('the menu and the button say that an agent is connected', async () => {
    connections([row()]);
    await mount();
    const button = await slot().findByRole('button', {name: CONNECTED});
    // The painted word stays short, so the bar keeps its widths.
    expect(button).toHaveTextContent(/^Connected$/);
    expect(button).toHaveAttribute('title', CONNECTED);
    foldBar();
    expect(await openMenu()).toContain(CONNECTED);
  });

  it('reads the connections again when the tab comes back, so a revoked one does not stay', async () => {
    connections([row()]);
    onTestFinished(() => focusManager.setFocused(undefined));
    await mount();
    expect(await slot().findByRole('button', {name: CONNECTED})).toBeInTheDocument();
    connections([row({status: 'revoked'})]);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    expect(await slot().findByRole('button', {name: CONNECT})).toBeInTheDocument();
  });

  it('changes to Connected when the dialog finds the connection', async () => {
    const {answered} = await mount();
    await answered();
    connections([row()]);
    await userEvent.click(connectButton());
    await waitFor(() => expect(slot().getByRole('button', {name: CONNECTED, hidden: true})).toBeInTheDocument());
  });

  it('stops reading Connected when a later check fails', async () => {
    connections([row()]);
    await mount();
    await userEvent.click(await slot().findByRole('button', {name: CONNECTED}));
    connections('fail');
    await userEvent.click(await screen.findByRole('button', {name: 'Check the connection'}));
    await waitFor(() => expect(slot().getByRole('button', {name: CONNECT, hidden: true})).toBeInTheDocument());
  });

  it('?connect=agent opens it; closing removes only that param and adds no history entry', async () => {
    await mount({path: `${PAGE}&section=methods&connect=agent`});
    expect(await screen.findByRole('heading', {name: CONNECT})).toBeInTheDocument();
    await close();
    expect(where().textContent).toBe('?tab=protocol&section=methods');
    expect(where()).toHaveAttribute('data-nav', 'REPLACE');
  });

  it('opening it from the header replaces the history entry too', async () => {
    await mount();
    await userEvent.click(connectButton());
    expect(where()).toHaveAttribute('data-nav', 'REPLACE');
  });

  it('does not scroll the document when it opens or closes', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    await mount({path: `${PAGE}&section=methods`});
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    const before = scroll.mock.calls.length;
    await userEvent.click(connectButton());
    await close();
    expect(scroll.mock.calls).toHaveLength(before);
  });

  it('gives focus back to the button', async () => {
    await mount();
    await userEvent.click(connectButton());
    await close();
    expect(connectButton()).toHaveFocus();
  });

  it('gives focus back to More actions when it was opened there', async () => {
    foldBar();
    await mount();
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', {name: CONNECT}));
    await settle();
    await close();
    expect(more()).toHaveFocus();
  });

  it('gives focus back to a control elsewhere that opened it by the address', async () => {
    await mount();
    await userEvent.click(screen.getByRole('button', {name: 'elsewhere'}));
    expect(await screen.findByRole('heading', {name: CONNECT})).toBeInTheDocument();
    await close();
    expect(screen.getByRole('button', {name: 'elsewhere'})).toHaveFocus();
  });

  // Safari does not focus a button on a mouse click, so the body holds the focus when the dialog opens.
  it('gives focus to the header button when nothing held it at opening', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', {name: 'elsewhere'}));
    expect(await screen.findByRole('heading', {name: CONNECT})).toBeInTheDocument();
    await close();
    expect(connectButton()).toHaveFocus();
  });

  it('reads again when the network returns after a failed read', async () => {
    connections('fail');
    const {answered} = await mount();
    await answered();
    const calls = connections([row()]);
    onTestFinished(() => onlineManager.setOnline(true));
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    expect(await slot().findByRole('button', {name: CONNECTED})).toBeInTheDocument();
    expect(calls()).toBe(1);
  });

  it('keeps unsaved text while it opens and closes', async () => {
    await mount();
    fireEvent.change(await screen.findByLabelText('Title'), {target: {value: 'Unsaved title'}});
    await userEvent.click(connectButton());
    await close();
    expect(screen.getByLabelText('Title')).toHaveValue('Unsaved title');
    expect(slot().getByRole('button', {name: 'Save'})).toBeInTheDocument();
  });

  it('keeps the start box text while it opens and closes', async () => {
    await mount({read: empty()});
    await userEvent.type(await screen.findByLabelText('Your question or idea'), 'Do statins help?');
    await userEvent.click(connectButton());
    await close();
    expect(screen.getByLabelText('Your question or idea')).toHaveValue('Do statins help?');
  });
});
