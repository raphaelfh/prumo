/** Search without a strategy: what the protocol says comes first, and nothing of it is used before it is asked for. */
import {act, screen, waitFor, within} from '@testing-library/react';
import {focusManager} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {StrategyDocument} from '@/lib/search/strategyDocument';
import type {ProtocolQueryRead, StrategyPageRead} from '@/services/strategyService';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';

const PARTS: StrategyPageRead['concepts'] = [
  {element: 'population', name: 'Population', description: 'Adults with sepsis', suggested: true},
  {element: 'index_models', name: 'Index models', description: 'Prediction models', suggested: true},
  {element: 'comparator_models', name: 'Comparator', description: 'Usual care', suggested: false},
  {element: 'outcomes', name: 'Outcomes', description: '30-day mortality', suggested: false},
];
const TYPED = protocolQueryRead({origin: 'typed', protocol_text: 'asthma, by hand'});
const WHEEZE = blocksStrategy(word('wheeze'));
const savedQuery = (over: Partial<ProtocolQueryRead> = {}) => {
  const {query_text} = strategyRead(WHEEZE);
  return protocolQueryRead({
    origin: 'saved', protocol_text: query_text, query_text, document: WHEEZE, strategy_version: 1, saved_at: '2026-12-20T12:00:00Z', ...over,
  });
};

interface SetUp {
  read?: ProtocolQueryRead;
  concepts?: StrategyPageRead['concepts'];
  document?: StrategyDocument | null;
  canReview?: boolean;
  canEdit?: boolean;
  before?: (protocol: ReturnType<typeof createProtocolServer>) => void;
}
function open({read = protocolQueryRead(), concepts = PARTS, document = null, canReview = true, canEdit = canReview, before}: SetUp = {}) {
  serveSearches(() => [], canReview);
  const pubmed = servePubmed();
  const api = serveStrategy(document && strategyRead(document), {canReview, concepts});
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: read.protocol_text});
  protocol.query.read = read;
  before?.(protocol);
  renderSearch(STRATEGY_PATH, {protocol, read: canEdit ? undefined : (stored) => ({...stored, can_edit: false})});
  return {api, protocol, pubmed};
}

const button = (name: string | RegExp) => screen.findByRole('button', {name});
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const block = async (name: string) => within(await screen.findByRole('region', {name}));
const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const tick = (name: string) => screen.findByRole('checkbox', {name});
const afterDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));
/** The filled button is the one without a variant's outline or underline. */
const filled = () => screen.getAllByRole('button').filter((one) => /(^| )bg-primary( |$)/.test(one.className));
const startOver = async () => {
  await press('Start over');
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Start over'}));
};

afterEach(() => act(() => focusManager.setFocused(undefined)));

describe('a text typed in the protocol', () => {
  const TITLE = 'Your protocol already has a search text';

  it('comes first, with the only filled button', async () => {
    open({read: TYPED});
    expect((await block(TITLE)).getByText('asthma, by hand')).toBeVisible();
    expect(await block('Or start again from your question')).toBeTruthy();
    expect(filled().map((one) => one.textContent)).toEqual(['Check it as a PubMed query']);
    // The block has the way to the field: it is not offered twice.
    expect(screen.queryByRole('button', {name: 'Write the strategy in the protocol'})).toBeNull();
  });

  it('is looked at in a box, neither saved nor sent before it is used', async () => {
    const {api, pubmed} = open({read: TYPED});
    await press('Check it as a PubMed query');
    expect(screen.getByRole('heading', {name: 'Check your search text'})).toBeVisible();
    expect(box()).toHaveValue('asthma, by hand');
    expect(box()).toHaveFocus();
    await userEvent.type(box(), ' too');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    expect(pubmed.checks).toHaveLength(0);
    await press('Use this query');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0]).toMatchObject({row_version: null, document: {mode: 'text', query_text: 'asthma, by hand too'}});
    expect(document.body).not.toHaveFocus();
  });

  it('Back asks before it drops what was typed, and returns to its button', async () => {
    open({read: TYPED});
    await press('Check it as a PubMed query');
    await userEvent.type(box(), ' too');
    await press('Back');
    const asked = async () => within(await screen.findByRole('alertdialog', {name: 'Discard this query?'}));
    await userEvent.click((await asked()).getByRole('button', {name: 'Cancel'}));
    expect(box()).toHaveValue('asthma, by hand too');
    await waitFor(() => expect(screen.getByRole('button', {name: 'Back'})).toHaveFocus());
    await press('Back');
    await userEvent.click((await asked()).getByRole('button', {name: 'Discard'}));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Check it as a PubMed query'})).toHaveFocus());
    await press('Check it as a PubMed query');
    expect(box()).toHaveValue('asthma, by hand');
    // Nothing of the person's: it does not ask.
    await press('Back');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await button('Check it as a PubMed query')).toHaveFocus();
  });

  it('a reviewer has no way to a field they cannot edit', async () => {
    open({read: TYPED, canEdit: false});
    expect((await block(TITLE)).queryByRole('button', {name: 'Edit it in the protocol'})).toBeNull();
  });
});

describe('a strategy saved to the protocol', () => {
  const TITLE = 'Your protocol has a saved strategy';

  it('is used at once when there is nothing to replace, and the view keeps the focus', async () => {
    const {api} = open({read: savedQuery({saved_by_name: 'Ana Souza', question_changed: true})});
    const saved = await block(TITLE);
    expect(saved.getByText('Saved on Dec 20, 2026 by Ana Souza')).toBeVisible();
    expect(saved.getByText('The research question changed after this strategy was saved.')).toBeVisible();
    await press("Use the protocol's strategy");
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0]).toEqual({row_version: null, document: WHEEZE});
    expect(document.body).not.toHaveFocus();
  });

  it('after Start over it asks, and the known articles stay as it says', async () => {
    const known = [{kind: 'pmid', value: '1'}];
    const {api} = open({read: savedQuery(), document: textStrategy('asthma', {known_articles: known})});
    await startOver();
    await press("Use the protocol's strategy");
    const dialog = within(await screen.findByRole('alertdialog', {name: "Use the protocol's strategy?"}));
    expect(dialog.getByText(/Known articles stay/)).toBeVisible();
    await userEvent.click(dialog.getByRole('button', {name: 'Use it'}));
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0]).toEqual({row_version: 1, document: {...WHEEZE, known_articles: known}});
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.body).not.toHaveFocus();
  });
});

describe('the parts of the question', () => {
  it('the suggested ones start ticked, and become the concepts in order', async () => {
    const {api} = open();
    expect(await tick('Population')).toBeChecked();
    expect(await tick('Index models')).toBeChecked();
    expect(await tick('Comparator')).not.toBeChecked();
    expect(await tick('Outcomes')).toHaveAccessibleDescription('30-day mortality');
    await userEvent.click(await tick('Index models'));
    await userEvent.click(await tick('Outcomes'));
    expect(filled().map((one) => one.textContent)).toEqual(['Build with these 2 concepts']);
    await press('Build with these 2 concepts');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({mode: 'blocks', concepts: [{element: 'population'}, {element: 'outcomes'}]});
  });

  it('none ticked: off, and it says why', async () => {
    open({concepts: PARTS.slice(2)});
    const none = await button('Build with these concepts');
    expect(none).toBeDisabled();
    expect(none).toHaveAccessibleDescription('Tick at least one part.');
    await userEvent.click(await tick('Outcomes'));
    expect(await button('Build with this concept')).toBeEnabled();
    expect(screen.queryByText('Tick at least one part.')).toBeNull();
  });
});

describe('what the protocol read does to it', () => {
  it('while it is read no way is put first, and a query can be pasted', async () => {
    let answer = () => {};
    open({read: TYPED, before: ({query}) => void (query.hold = new Promise<void>((resolve) => (answer = resolve)))});
    expect(await screen.findByTestId('start-skeleton')).toBeInTheDocument();
    expect(filled()).toHaveLength(0);
    expect(await button('Paste a PubMed query')).toBeEnabled();
    answer();
    expect(await button('Check it as a PubMed query')).toBeVisible();
  });

  it('failed, it says so and the question still starts a strategy', async () => {
    open({before: ({query}) => void (query.fail = () => refusal(404, 'NOT_FOUND'))});
    expect(await screen.findByText('Could not compare with the protocol')).toBeVisible();
    expect(await button('Build with these 2 concepts')).toBeEnabled();
  });
});

describe('a pasted query', () => {
  it('empty or too long, it says why and is not used', async () => {
    const {api} = open();
    await press('Paste a PubMed query');
    await press('Use this query');
    expect(screen.getByRole('alert')).toHaveTextContent('Write or paste a query.');
    expect(box()).toHaveFocus();
    await userEvent.paste('a'.repeat(50_001));
    expect(screen.getByRole('alert')).toHaveTextContent('longer than 50,000 characters');
    await press('Use this query');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('stays in its box when a colleague saves a strategy meanwhile, and using it is a conflict', async () => {
    const {api} = open();
    await press('Paste a PubMed query');
    await userEvent.type(box(), 'mine');
    api.stored = strategyRead(textStrategy('theirs'), 1);
    const reads = api.gets;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(api.gets).toBeGreaterThan(reads));
    await afterDelay();
    expect(box()).toHaveValue('mine');
    await press('Use this query');
    expect(await screen.findByRole('dialog', {}, {timeout: 3000})).toBeInTheDocument();
    expect(api.stored).toMatchObject({row_version: 1, document: {query_text: 'theirs'}});
  });
});

it('a viewer reads the text and the parts, and has no button that writes', async () => {
  open({read: TYPED, canReview: false});
  expect(await screen.findByRole('heading', {name: 'No strategy here yet'})).toBeVisible();
  expect((await block('Search text in the protocol')).getByText('asthma, by hand')).toBeVisible();
  expect((await block('Parts of the question')).getByText('30-day mortality')).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  for (const name of [/^Build with/, /^Check it/, /^Paste/, /^Write/, /^Edit it/]) expect(screen.queryByRole('button', {name})).toBeNull();
});
