import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {focusManager} from '@tanstack/react-query';
import {http} from 'msw';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  LIST_PATH,
  lostAnswer,
  renderSearch,
  searchRow,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  STRATEGY_URL,
  strategyRead,
  textStrategy,
  openNote,
  LIMITS_NOTE,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const note = () => screen.getByRole('textbox', {name: LIMITS_NOTE});
const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
/** Pastes a query on the start screen and uses it. */
const pasteAndUse = async (query: string) => {
  await press('Paste a PubMed query');
  await userEvent.type(box(), query);
  await press('Use this query');
};
const findBox = () => screen.findByRole('textbox', {name: 'PubMed query'});
/** Past the save delay. */
const afterDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));

function start(path = STRATEGY_PATH, strategy = strategyRead(), options?: Parameters<typeof serveStrategy>[1]) {
  serveSearches(() => [], options?.canReview ?? true);
  const api = serveStrategy(strategy, options);
  renderSearch(path);
  return api;
}

afterEach(() => vi.restoreAllMocks());

describe('StrategyView', () => {
  it('loading shows the skeleton', async () => {
    serveSearches(() => []);
    const api = serveStrategy(strategyRead());
    const answer = api.hold();
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByTestId('strategy-skeleton')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Build a search'})).toBeNull();
    answer();
    expect(await findBox()).toHaveValue('asthma');
    expect(screen.queryByTestId('strategy-skeleton')).toBeNull();
  });

  it('a long text without spaces wraps inside the view', async () => {
    start();
    expect((await findBox()).closest('.wrap-anywhere')).toContainElement(screen.getByRole('complementary'));
  });

  it('nothing yet: the parts of the question start blocks', async () => {
    const api = start(STRATEGY_PATH, null as never, {
      concepts: [{element: 'population', name: 'Population', description: '', suggested: true}],
    });
    await screen.findByText('Build your PubMed search');
    await press('Build with this concept');
    expect(screen.getByRole('textbox', {name: 'Concept name'})).toHaveValue('Population');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0]).toMatchObject({row_version: null, document: {mode: 'blocks', concepts: [{terms: []}]}});
  });

  it('nothing yet: a pasted query is saved once it is used', async () => {
    const api = start(STRATEGY_PATH, null as never);
    await screen.findByText('Build your PubMed search');
    await press('Paste a PubMed query');
    expect(box()).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.type(box(), 'asthma');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    await press('Use this query');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0]).toMatchObject({row_version: null, document: {mode: 'text', query_text: 'asthma'}});
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('with a saved strategy and no search, Sources has a row for PubMed, and Search shows the strategy and sends no PUT', async () => {
    const api = start(LIST_PATH);
    const databases = within(await screen.findByRole('region', {name: 'Databases'}));
    expect(databases.getByText('PubMed')).toBeInTheDocument();
    expect(databases.getByText('Not searched')).toBeInTheDocument();
    await press('Strategy view');
    expect(await findBox()).toHaveValue('asthma');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('Build a search on Sources before the read answered starts nothing', async () => {
    serveSearches(() => []);
    const api = serveStrategy(null);
    const answer = api.hold();
    renderSearch(LIST_PATH);
    await screen.findByText('No search yet');
    await press('Build a search');
    expect(await screen.findByTestId('strategy-skeleton')).toBeInTheDocument();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    answer();
    expect(await screen.findByText('Build your PubMed search')).toBeInTheDocument();
    expect(api.puts).toHaveLength(0);
  });

  it('a failed read offers a retry, and Sources still works', async () => {
    serveSearches(() => [searchRow()]);
    server.use(http.get(STRATEGY_URL, () => lostAnswer()));
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByText('Could not load the strategy')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Build a search'})).toBeNull();
    await press('Sources view');
    expect(await screen.findByRole('region', {name: 'Databases'})).toBeVisible();
    await press('Strategy view');
    const again = await screen.findByRole('button', {name: 'Try again'});
    serveStrategy(strategyRead());
    await userEvent.click(again);
    expect(await findBox()).toHaveValue('asthma');
  });

  it('a viewer reads and sees no write control', async () => {
    const api = start(STRATEGY_PATH, strategyRead(textStrategy('asthma', {limits_note: 'Since 2010'})), {canReview: false});
    expect(await findBox()).toHaveAttribute('readonly');
    await openNote(LIMITS_NOTE);
    expect(note()).toHaveAttribute('readonly');
    expect(screen.getByText(/Only reviewers and managers can change it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Start over'})).toBeNull();
    await userEvent.type(box(), 'x');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  async function conflicted() {
    const api = start();
    await findBox();
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await userEvent.type(box(), ' mine');
    const dialog = await screen.findByRole('dialog', {}, {timeout: 3000});
    return {api, dialog};
  }

  it('the conflict shows their query, and Copy mine copies mine', async () => {
    const user = userEvent.setup();
    const {dialog} = await conflicted();
    expect(within(dialog).getByText(/Bia saved it on Dec 20, 2026/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', {name: 'The other query'})).toHaveValue('theirs');
    expect(within(dialog).getByRole('textbox', {name: 'Your query'})).toHaveValue('asthma mine');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(within(dialog).getByRole('button', {name: 'Copy mine'}));
    expect(await within(dialog).findByText(/Could not copy/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', {name: 'Copy mine'}));
    expect(await within(dialog).findByRole('button', {name: 'Copied'})).toBeInTheDocument();
    expect(write).toHaveBeenLastCalledWith('asthma mine');
  });

  it('closing the conflict without a choice saves nothing, and the bar opens it again', async () => {
    const {api, dialog} = await conflicted();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const open = screen.getByRole('button', {name: 'See the other version'});
    await waitFor(() => expect(open).toHaveFocus());
    expect(screen.getByText('Not saved: this strategy was changed elsewhere.')).toBeInTheDocument();
    expect(box()).toHaveAttribute('readonly');
    await afterDelay();
    expect(api.puts).toHaveLength(1);

    // The conflict dialog gives the focus back.
    await userEvent.click(open);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(open).toHaveFocus());
  });

  it('Use the other version shows their query and returns the focus to the view', async () => {
    const {dialog} = await conflicted();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(box()).toHaveValue('theirs');
    expect(screen.queryByRole('button', {name: 'See the other version'})).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('leaving with an unanswered conflict asks first', async () => {
    const {dialog} = await conflicted();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await press('Go to PRISMA');
    expect(await screen.findByRole('alertdialog', {name: 'Leave without saving?'})).toBeInTheDocument();
  });

  it('a newer version is not typed over unseen: it becomes a conflict', async () => {
    const api = start();
    await findBox();
    await userEvent.click(box());
    api.stored = strategyRead(textStrategy('theirs'), 2);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(api.gets).toBe(2));
    await afterDelay();
    expect(box()).toHaveValue('asthma');
    await userEvent.type(box(), ' mine');
    expect(await screen.findByRole('dialog', {}, {timeout: 3000})).toBeInTheDocument();
    expect(api.stored?.document).toMatchObject({query_text: 'theirs'});
    act(() => focusManager.setFocused(undefined));
  });

  it('a box cleared over a newer version sends nothing, and the text typed next is a conflict', async () => {
    const api = start();
    await findBox();
    await userEvent.click(box());
    api.stored = strategyRead(textStrategy('theirs'), 2);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(api.gets).toBe(2));
    // The answer has landed, under a box that keeps its own text.
    await afterDelay();
    await userEvent.clear(box());
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    await userEvent.type(box(), 'mine');
    expect(await screen.findByRole('dialog', {}, {timeout: 3000})).toBeInTheDocument();
    expect(api.puts.map((put) => put.row_version)).toEqual([1]);
    expect(api.stored).toMatchObject({row_version: 2, document: {query_text: 'theirs'}});
    act(() => focusManager.setFocused(undefined));
  });

  it('a first strategy pasted and saved, then cleared over a newer version, says why, and the next text is a conflict', async () => {
    const api = start(STRATEGY_PATH, null as never);
    await screen.findByText('Build your PubMed search');
    await pasteAndUse('asthma');
    // In the box: a newer version does not replace what is being written.
    await userEvent.click(box());
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    const reads = api.gets;
    api.stored = strategyRead(textStrategy('theirs'), 2);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(api.gets).toBeGreaterThan(reads));
    // The answer has landed, under a box that keeps its own text.
    await afterDelay();
    act(() => focusManager.setFocused(undefined));
    await userEvent.clear(box());
    expect(screen.getByRole('alert')).toHaveTextContent('Write or paste a query.');
    await userEvent.type(box(), 'mine');
    expect(await screen.findByRole('dialog', {}, {timeout: 3000})).toBeInTheDocument();
    expect(api.puts.map((put) => put.row_version)).toEqual([null, 1]);
    expect(api.stored).toMatchObject({row_version: 2, document: {query_text: 'theirs'}});
  });

  it('an empty or too long query says why and keeps the last one', async () => {
    const api = start();
    await findBox();
    await userEvent.clear(box());
    expect(screen.getByRole('alert')).toHaveTextContent('Write or paste a query.');
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    await userEvent.click(box());
    await userEvent.paste('a'.repeat(50_001));
    expect(screen.getByRole('alert')).toHaveTextContent('longer than 50,000 characters');
    await openNote(LIMITS_NOTE);
    await userEvent.type(note(), 'why');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({query_text: 'asthma', limits_note: 'why'});
    expect((box() as HTMLTextAreaElement).value).toHaveLength(50_001);
  });

  it('start over asks first, and stores nothing until the next edit', async () => {
    const api = start();
    await findBox();
    await press('Start over');
    const dialog = screen.getByRole('alertdialog', {name: 'Start over?'});
    await userEvent.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Start over'})).toHaveFocus());
    await press('Start over');
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name: 'Start over'}));
    expect(await screen.findByText('Build your PubMed search')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Start with an empty concept'})).toHaveFocus());
    expect(screen.getByText('Your previous strategy is kept until you start a new one.')).toBeInTheDocument();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    await press('Paste a PubMed query');
    expect(box()).toHaveValue('');
  });

  it('going to Sources sends the draft at once, and coming back finds it', async () => {
    const api = start();
    await userEvent.type(await findBox(), ' more');
    const answer = api.hold();
    await press('Sources view');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 500});
    await screen.findByRole('region', {name: 'Databases'});
    answer();
    await press('Strategy view');
    expect(await findBox()).toHaveValue('asthma more');
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    await afterDelay();
    expect(api.puts).toHaveLength(1);
  });

  it.each([
    ['the sidebar', () => press('Go to PRISMA')],
    ['Back', async () => act(() => window.history.back())],
  ])('leaving by %s with a valid unsaved draft sends it at once, with no question', async (_, leave) => {
    const api = start();
    await findBox();
    await userEvent.type(box(), ' more');
    await leave();
    await waitFor(() => expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull());
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 500});
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  const leaveAnyway = async () =>
    userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));

  it('leaving with an unsaved strategy asks first, and Leave without saving sends nothing more', async () => {
    const api = start();
    await findBox();
    api.next = {response: lostAnswer};
    await userEvent.type(box(), ' more');
    expect(await screen.findByText('Not saved', {}, {timeout: 3000})).toBeInTheDocument();
    await press('Go to PRISMA');
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    expect(box()).toHaveValue('asthma more');
    await press('Go to PRISMA');
    await leaveAnyway();
    await afterDelay();
    expect(api.puts).toHaveLength(1);
  });

  it('Leave without saving drops the waiting save of a refused text too', async () => {
    const api = start();
    await findBox();
    await userEvent.clear(box());
    await openNote(LIMITS_NOTE);
    await userEvent.type(note(), 'why');
    await press('Go to PRISMA');
    await leaveAnyway();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('Back with a failed draft, which nothing asks about, tries it again', async () => {
    const api = start();
    await findBox();
    api.next = {response: lostAnswer};
    await userEvent.type(box(), ' more');
    expect(await screen.findByText('Not saved', {}, {timeout: 3000})).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(api.puts).toHaveLength(2), {timeout: 500});
  });

  const leaveByBack = async () => {
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull());
  };

  it('a conflict left by Back is there on return', async () => {
    const {api, dialog} = await conflicted();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
    await leaveByBack();
    act(() => window.history.forward());
    const again = await screen.findByRole('dialog');
    expect(within(again).getByRole('textbox', {name: 'Your query'})).toHaveValue('asthma mine');
    expect(api.puts).toHaveLength(1);
    await userEvent.click(within(again).getByRole('button', {name: 'Use the other version'}));
    expect(box()).toHaveValue('theirs');
  });

  const blocksNamed = (name: string) =>
    ({
      version: 1,
      mode: 'blocks',
      concepts: [{id: 'c1', name, element: null, terms: []}],
      limits: {dates: null, languages: null, types: null, humans: null},
      known_articles: [],
      reused: [],
    }) as StrategyDocument;

  it.each(['text', 'blocks'])('Open strategy of the not-saved message leads to the kept draft (%s)', async (mode) => {
    const said = vi.spyOn(toast, 'error');
    const api = start(STRATEGY_PATH, null as never, {
      concepts: [{element: 'population', name: 'Population', description: '', suggested: true}],
    });
    await screen.findByText('Build your PubMed search');
    api.next = {response: lostAnswer};
    if (mode === 'blocks') await press('Build with this concept');
    else await pasteAndUse('mine');
    await press('Go to PRISMA');
    await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
    const action = said.mock.calls[0][1]?.action as unknown as {label: string; onClick: (event: object) => void};
    expect(action.label).toBe('Open strategy');
    act(() => action.onClick({preventDefault: () => {}}));
    if (mode === 'blocks') expect(await screen.findByRole('textbox', {name: 'Concept name'})).toHaveValue('Population');
    else expect(await findBox()).toHaveValue('mine');
    expect(window.location.pathname + window.location.search).toBe(STRATEGY_PATH);
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    await press('Try again');
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('the buttons that start a strategy wait while a conflict does', async () => {
    const api = start();
    await findBox();
    api.stored = strategyRead(textStrategy('theirs'), 2);
    const answer = api.hold();
    await userEvent.type(box(), ' mine');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    await press('Start over');
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name: 'Start over'}));
    expect(await screen.findByRole('button', {name: 'Start with an empty concept'})).toBeEnabled();
    answer();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', {name: 'Start with an empty concept'})).toBeDisabled();
    expect(screen.getByRole('button', {name: 'Paste a PubMed query'})).toBeDisabled();
    expect(screen.getByRole('button', {name: 'Paste a PubMed query'})).toHaveAccessibleDescription(
      'Not saved: this strategy was changed elsewhere.',
    );
  });

  it.each([
    ['text', textStrategy('theirs')],
    ['blocks', blocksNamed('Theirs')],
  ])('a refused text stays in its box when a newer version (%s) arrives, and saving it is a conflict', async (_, theirs) => {
    const api = start();
    await findBox();
    await userEvent.clear(box());
    await userEvent.click(box());
    await userEvent.paste('a'.repeat(50_001));
    act(() => box().blur());
    api.stored = strategyRead(theirs, 2);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(api.gets).toBe(2));
    await afterDelay();
    act(() => focusManager.setFocused(undefined));
    expect((box() as HTMLTextAreaElement).value).toHaveLength(50_001);
    expect(api.puts).toHaveLength(0);
    await userEvent.clear(box());
    await userEvent.type(box(), 'mine');
    expect(await screen.findByRole('dialog', {}, {timeout: 3000})).toBeInTheDocument();
    expect(api.stored?.row_version).toBe(2);
  });

  it('another project with an unsaved draft: the draft goes to its own, and the other opens clean', async () => {
    serveSearches(() => []);
    const old = serveStrategy(strategyRead(), {projectId: 'p1'});
    const other = serveStrategy(null, {projectId: 'p2'});
    renderSearch(STRATEGY_PATH);
    await findBox();
    await userEvent.type(box(), ' more');
    await press('Go to another project');
    expect(await screen.findByText('Build your PubMed search')).toBeInTheDocument();
    await waitFor(() => expect(old.puts).toHaveLength(1), {timeout: 500});
    expect(old.puts[0].document).toMatchObject({query_text: 'asthma more'});
    await afterDelay();
    expect(other.puts).toHaveLength(0);
    expect(screen.queryByText('Not saved')).toBeNull();
  });

  it('nothing typed is in the URL or in a browser store', async () => {
    const api = start(STRATEGY_PATH, strategyRead(textStrategy('asthma') as StrategyDocument));
    await findBox();
    await userEvent.type(box(), ' secretword');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    const kept = [window.location.href, JSON.stringify(window.history.state), JSON.stringify(localStorage), JSON.stringify(sessionStorage)];
    expect(kept.join()).not.toContain('secretword');
  });
});
