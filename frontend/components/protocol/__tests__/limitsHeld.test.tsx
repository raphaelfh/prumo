/** A limit half written while the strategy under it changes, and the panel after a jump out of it. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';

const LATER = {timeout: 3000};
const PANEL = {name: 'Where and when to search'};
const CONFLICT = {name: 'This strategy was changed elsewhere'};
const FROM = 'Published from';

const blocks = (limits: Partial<NonNullable<BlocksStrategy['limits']>> = {}) => {
  const document = blocksStrategy(word('asthma')) as BlocksStrategy;
  return {...document, limits: {...document.limits, ...limits}} as StrategyDocument;
};
const since = (from_date: string) => ({dates: {from_date, to_date: null, reason: 'Theirs'}});
const limitsOf = (document: StrategyDocument) => (document as BlocksStrategy).limits;

function open() {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategyRead(blocks()));
  const wheeze = blocksStrategy(word('wheeze'));
  const {query_text} = strategyRead(wheeze);
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: query_text});
  protocol.query.read = protocolQueryRead({
    origin: 'saved',
    protocol_text: query_text,
    query_text,
    document: wheeze,
    strategy_version: 1,
    saved_at: '2026-12-20T12:00:00Z',
  });
  renderSearch(STRATEGY_PATH, {protocol});
  return api;
}
const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const readAgain = () => act(async () => void window.dispatchEvent(new Event('visibilitychange')));
const noDialog = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const panel = async () => within(await screen.findByRole('dialog', PANEL));
async function openPanel() {
  await press('Edit where and when to search');
  const dialog = await panel();
  await dialog.findByLabelText(FROM);
  return dialog;
}
const useTheirs = async () =>
  userEvent.click(within(await screen.findByRole('dialog', CONFLICT, LATER)).getByRole('button', {name: 'Use the other version'}));

afterEach(() => clearAllStrategyDrafts());

describe('half a date in the panel', () => {
  it('stays when the other version of the strategy is taken, and is then written over that one', async () => {
    const api = open();
    const dialog = await openPanel();
    await userEvent.type(dialog.getByLabelText(FROM), '2010-01-01');
    api.stored = strategyRead(blocks(since('2005-01-01')), 2);
    await userEvent.click(dialog.getByRole('checkbox', {name: 'English'}));
    await userEvent.type(dialog.getByLabelText('Reason for the languages'), 'Mine');
    await useTheirs();
    const after = await panel();
    expect(after.getByLabelText(FROM)).toHaveValue('2010-01-01');
    await userEvent.type(after.getByLabelText('Reason for the dates'), 'New drug');
    await waitFor(() => expect(limitsOf(api.stored!.document)?.dates).toMatchObject({from_date: '2010-01-01', reason: 'New drug'}), LATER);
    expect(screen.queryByRole('dialog', CONFLICT)).toBeNull();
  });

  it('over a date somebody else stored meanwhile meets a conflict, and writes over nothing', async () => {
    const api = open();
    const dialog = await openPanel();
    await userEvent.type(dialog.getByLabelText(FROM), '2010-01-01');
    api.stored = strategyRead(blocks(since('2005-01-01')), 2);
    const reads = api.gets;
    await readAgain();
    await waitFor(() => expect(api.gets).toBeGreaterThan(reads));
    await wait(50);
    await userEvent.type(dialog.getByLabelText('Reason for the dates'), 'N');
    expect(await screen.findByRole('dialog', CONFLICT, LATER)).toBeInTheDocument();
    expect(limitsOf(api.stored.document)).toMatchObject(since('2005-01-01'));
  });

  it("is saved without a conflict after the page's own save of another limit", async () => {
    const api = open();
    const dialog = await openPanel();
    await userEvent.type(dialog.getByLabelText(FROM), '2010-01-01');
    await userEvent.click(dialog.getByRole('checkbox', {name: 'English'}));
    await userEvent.type(dialog.getByLabelText('Reason for the languages'), 'Mine');
    await waitFor(() => expect(limitsOf(api.stored!.document)?.languages?.reason).toBe('Mine'), LATER);
    await userEvent.type(dialog.getByLabelText('Reason for the dates'), 'New drug');
    await waitFor(() => expect(limitsOf(api.stored!.document)?.dates?.reason).toBe('New drug'), LATER);
    expect(screen.queryByRole('dialog', CONFLICT)).toBeNull();
  });
});

it('half a limit waits closed while a conflict is open, and has its values after it', async () => {
  const api = open();
  const term = await screen.findByRole('textbox', {name: 'Add a word or a phrase'});
  api.stored = strategyRead(blocks(since('2005-01-01')), 2);
  const answer = api.hold();
  await userEvent.type(term, 'sepsis{Enter}');
  await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
  await press('Add a limit');
  await userEvent.click(await screen.findByRole('menuitem', {name: 'Publication type'}));
  const LIMIT = {name: 'Publication type'};
  const dialog = within(await screen.findByRole('dialog', LIMIT));
  await userEvent.click(dialog.getByRole('checkbox', {name: 'Review'}));
  await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Only');
  await act(async () => answer());
  await screen.findByRole('dialog', CONFLICT);
  await waitFor(() => expect(screen.queryByRole('dialog', LIMIT)).toBeNull());
  await useTheirs();
  const again = within(await screen.findByRole('dialog', LIMIT));
  expect(again.getByRole('checkbox', {name: 'Review'})).toBeChecked();
  expect(again.getByRole('textbox', {name: 'Reason'})).toHaveValue('Only');
  await userEvent.type(again.getByRole('textbox', {name: 'Reason'}), ' reviews');
  await userEvent.click(again.getByRole('button', {name: 'Add'}));
  await waitFor(() => expect(limitsOf(api.stored!.document)).toMatchObject({...since('2005-01-01'), types: {reason: 'Only reviews'}}), LATER);
});

describe('half a limit of the dialog', () => {
  const types = (reason: string) => ({types: {types: ['Review' as const], reason}});
  const TYPES = {name: 'Publication type'};
  const HUMANS = {name: 'Humans'};
  const limitDialog = async (limit: {name: string}) => {
    await press('Add a limit');
    await userEvent.click(await screen.findByRole('menuitem', limit));
    return within(await screen.findByRole('dialog', limit));
  };
  const seen = async (api: ReturnType<typeof open>) => {
    const reads = api.gets;
    await readAgain();
    await waitFor(() => expect(api.gets).toBeGreaterThan(reads));
    await wait(50);
  };

  it.each([
    [TYPES, types('Theirs')],
    [HUMANS, {humans: {reason: 'Theirs'}}],
  ])('over one somebody else stored meanwhile meets a conflict, and writes over nothing: $name', async (limit, theirs) => {
    const api = open();
    const dialog = await limitDialog(limit);
    if (limit === TYPES) await userEvent.click(dialog.getByRole('checkbox', {name: 'Guideline'}));
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Mine');
    api.stored = strategyRead(blocks(theirs), 2);
    await seen(api);
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(await screen.findByRole('dialog', CONFLICT, LATER)).toBeInTheDocument();
    expect(limitsOf(api.stored.document)).toMatchObject(theirs);
  });

  it('is added without a conflict beside another limit somebody else stored', async () => {
    const api = open();
    const dialog = await limitDialog(HUMANS);
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Mine');
    api.stored = strategyRead(blocks(types('Theirs')), 2);
    await seen(api);
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    await waitFor(() => expect(limitsOf(api.stored!.document)).toMatchObject({...types('Theirs'), humans: {reason: 'Mine'}}), LATER);
    expect(screen.queryByRole('dialog', CONFLICT)).toBeNull();
  });

  it('is written over the other version once the person has taken that one', async () => {
    const api = open();
    const term = await screen.findByRole('textbox', {name: 'Add a word or a phrase'});
    api.stored = strategyRead(blocks({humans: {reason: 'Theirs'}}), 2);
    const answer = api.hold();
    await userEvent.type(term, 'sepsis{Enter}');
    await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
    const dialog = await limitDialog(HUMANS);
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Mine');
    await act(async () => answer());
    await useTheirs();
    const again = within(await screen.findByRole('dialog', HUMANS));
    await userEvent.click(again.getByRole('button', {name: 'Add'}));
    await waitFor(() => expect(limitsOf(api.stored!.document)?.humans?.reason).toBe('Mine'), LATER);
    expect(screen.queryByRole('dialog', CONFLICT)).toBeNull();
  });
});

it('a jump that starts in the panel closes it: Back finds the view without it', async () => {
  open();
  const dialog = await openPanel();
  await userEvent.click(dialog.getByRole('button', {name: /^Insert a starting text/}));
  await userEvent.click(await screen.findByRole('menuitem', {name: /^Shortcut: two databases/}));
  await waitFor(() => expect(screen.getByLabelText('Other sources')).toHaveFocus());
  await act(async () => window.history.back());
  expect(await screen.findByRole('button', {name: 'Edit where and when to search'})).toBeVisible();
  await wait(50);
  await noDialog();
});

describe('a menu open as the view is left by Back', () => {
  it.each([
    ['of the limits', 'Add a limit'],
    ['of the difference', 'What to do about the difference'],
    ['of a keyword', 'Add asthma attack to a concept'],
  ])('%s closes, and does not come back by itself', async (_, name) => {
    serveSearches(() => []);
    servePubmed();
    open();
    const api = serveStrategy(strategyRead(blocks()), {keywords: ['asthma attack']});
    await act(async () => {
      window.history.pushState(null, '', '/projects/p1?tab=protocol');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await press('Strategy view');
    await waitFor(() => expect(api.gets).toBeGreaterThan(0));
    await press(name);
    await screen.findByRole('menu');
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.getByLabelText('Title')).toBeVisible());
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await act(async () => window.history.forward());
    await waitFor(() => expect(screen.getByRole('button', {name})).toBeVisible());
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
