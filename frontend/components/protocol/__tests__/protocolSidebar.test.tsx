/** The page and the app's sidebar: what the page tells it, and what a click there asks of the page. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {useEffect} from 'react';
import {MemoryRouter, useLocation, useNavigate, type InitialEntry} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {useProtocolOutline} from '@/stores/protocolOutline';
import {clearAllStartText, keepStartText, setArrival} from '@/stores/protocolStartText';
import {serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

/** The page's own navigate, for a click in the sidebar, which is drawn elsewhere. */
let navigate: (to: InitialEntry) => void;
function Where() {
  const {search, state} = useLocation();
  const go = useNavigate();
  useEffect(() => {
    navigate = (to) => void (typeof to === 'string' ? go(to) : go(to, {state: to.state}));
  });
  return (
    <div data-testid="where" data-state={JSON.stringify(state)}>
      {search}
    </div>
  );
}

function mount({read, entry = '/projects/p1?tab=protocol'}: {read?: ProtocolRead; entry?: InitialEntry} = {}) {
  server.use(...createProtocolServer({}).handlers);
  if (read) server.use(http.get('*/api/v1/projects/p1/protocol', () => HttpResponse.json({ok: true, data: read})));
  render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <MemoryRouter initialEntries={[entry]}>
        <HeaderActionsProvider>
          <ProtocolPage projectId="p1" projectName="Heart study" />
          <Where />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return () => navigate;
}

const empty = (): ProtocolRead => protocolReadWith({}, {is_empty: true, is_unstarted: true, version: null});
const title = () => screen.findByLabelText('Title');

describe('the protocol page beside the sidebar', () => {
  it('is told what is left in each section, and forgets it when the page goes', async () => {
    mount();
    await title();
    await waitFor(() => expect(useProtocolOutline.getState().left?.registration).toBeGreaterThan(0));
    expect(useProtocolOutline.getState().active).toBe('question');
    const before = useProtocolOutline.getState().left?.question ?? 0;
    fireEvent.change(await title(), {target: {value: 'A title'}});
    await waitFor(() => expect(useProtocolOutline.getState().left?.question).toBe(before - 1));
    cleanup();
    expect(useProtocolOutline.getState()).toEqual({active: null, left: null});
  });

  it('is told nothing is counted on the start box', async () => {
    mount({read: empty()});
    await screen.findByRole('heading', {name: 'What do you want to find out?'});
    expect(useProtocolOutline.getState()).toEqual({active: 'question', left: null});
  });

  const click = (section: string): InitialEntry => ({
    pathname: '/projects/p1',
    search: `?tab=protocol&section=${section}`,
    state: {goToSection: true},
  });

  it('a later section asked for on the start box opens the document there, with no word about a colleague', async () => {
    mount({read: empty(), entry: click('methods')});
    await waitFor(() => expect(screen.getByRole('region', {name: 'Methods'})).toHaveFocus());
    expect(screen.queryByText(/Someone started this protocol/)).toBeNull();
    // Taken once: after a reload the start box is back.
    await waitFor(() => expect(screen.getByTestId('where')).toHaveAttribute('data-state', 'null'));
  });

  it('the research question asked for on the start box stays there', async () => {
    mount({read: empty(), entry: click('overview')});
    expect(await screen.findByRole('heading', {name: 'What do you want to find out?'})).toBeInTheDocument();
  });

  it.each([
    ['a short text', 'Do statins help?'],
    ['a text over 4,000 characters', 'x'.repeat(4001)],
  ])('%s, "Fill it in myself" pressed while the first read is pending: the start is off for good', async (_name, text) => {
    clearAllStartText();
    keepStartText('p1', text);
    setArrival('p1', 'draft');
    const go = mount({read: empty()});
    // After the mount: the page's fixtures answer the draft read too, and the last one registered wins.
    const drafts = serveDraft();
    let release = () => {};
    drafts.hold = new Promise<void>((resolve) => (release = resolve));
    await userEvent.click(await screen.findByRole('button', {name: 'Fill it in myself'}));
    await title();
    fireEvent.change(screen.getByLabelText('Review question'), {target: {value: ''}});
    act(() => go()(click('overview')));
    const box = await screen.findByLabelText('Your question or idea');
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole('button', {name: 'Draft my protocol'})).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(drafts.posts).toHaveLength(0);
    expect(box).toHaveValue(text.length > 4000 ? text : '');
    clearAllStartText();
  });

  it('an empty protocol: Research question shows the start box, whatever was open before', async () => {
    const go = mount({read: empty(), entry: click('eligibility')});
    await waitFor(() => expect(screen.getByRole('region', {name: 'Eligibility'})).toHaveFocus());
    act(() => go()(click('overview')));
    // The section that had the focus is gone: it goes to the box's heading, not to the body.
    await waitFor(() => expect(screen.getByRole('heading', {name: 'What do you want to find out?'})).toHaveFocus());
    await waitFor(() => expect(screen.getByTestId('where')).toHaveAttribute('data-state', 'null'));
    // Taken once: filling it in by hand is not sent back to the box.
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    expect(await title()).toBeInTheDocument();
    act(() => go()(click('overview')));
    expect(await screen.findByRole('heading', {name: 'What do you want to find out?'})).toBeInTheDocument();
  });

  it('Research question goes back to the box when only the search is written', async () => {
    const read = protocolReadWith({search_strategy: 'statins[tiab]'}, {is_empty: false, is_unstarted: true});
    const go = mount({read, entry: click('eligibility')});
    await waitFor(() => expect(screen.getByRole('region', {name: 'Eligibility'})).toHaveFocus());
    act(() => go()(click('overview')));
    expect(await screen.findByRole('heading', {name: 'What do you want to find out?'})).toBeInTheDocument();
  });

  it('with an unsaved databases edit, Research question still goes back to the box', async () => {
    const go = mount({read: empty(), entry: click('eligibility')});
    await userEvent.type(await screen.findByLabelText('Databases'), 'PubMed{Enter}');
    expect(await screen.findByText('PubMed')).toBeInTheDocument();
    act(() => go()(click('overview')));
    expect(await screen.findByRole('heading', {name: 'What do you want to find out?'})).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    await title();
    expect(screen.getByText('PubMed')).toBeInTheDocument();
  });

  it('with something typed, Research question shows the document and keeps the text', async () => {
    const go = mount({read: empty(), entry: click('eligibility')});
    fireEvent.change(await title(), {target: {value: 'A title'}});
    act(() => go()(click('overview')));
    await waitFor(() => expect(screen.getByRole('region', {name: 'Research question'})).toHaveFocus());
    expect(await title()).toHaveValue('A title');
  });

  it('Criteria board and Document sit in the research question, and each opens with the focus', async () => {
    mount({entry: '/projects/p1?tab=protocol&section=methods'});
    await title();
    const tabs = () => screen.getByRole('tablist', {name: 'Research question views'});
    expect(screen.getByRole('region', {name: 'Research question'})).toContainElement(tabs());
    await userEvent.click(within(tabs()).getByRole('tab', {name: 'Criteria board'}));
    await waitFor(() => expect(screen.getByRole('tab', {name: 'Criteria board', selected: true})).toHaveFocus());
    expect(screen.getByTestId('where').textContent).toContain('protocolTab=board');
    expect(screen.queryByLabelText('Title')).toBeNull();
    await userEvent.click(screen.getByRole('tab', {name: 'Document'}));
    expect(await title()).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: 'Document', selected: true})).toHaveFocus();
    expect(screen.getByTestId('where').textContent).not.toContain('protocolTab');
  });
});
