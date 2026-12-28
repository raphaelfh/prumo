/** Whether the protocol holds the strategy of the Search view: the line, its menu and the two dialogs. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {ProtocolVersionRead} from '@/lib/protocol/fields';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import type {ProtocolQueryRead} from '@/services/strategyService';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  DOCUMENT_PATH,
  refusal,
  renderSearch,
  sentence,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const SAME = 'Same as the protocol';
const DIFFERENT = 'Different from the protocol';
const NOT_YET = 'Not in the protocol yet';
const UNREAD = 'Could not compare with the protocol';
const QUESTION = 'The research question changed after this strategy was saved.';
const MENU = {name: 'What to do about the difference'};
const COMPARE = {name: 'Compare'};
const USE = {name: "Use the protocol's strategy"};
const COMPARING = {name: 'Compare with the protocol'};
const USING = {name: "Use the protocol's strategy?"};

/** The protocol holds the query of this document, frozen when it was saved. */
const savedQuery = (document: StrategyDocument, over: Partial<ProtocolQueryRead> = {}) => {
  const {query_text} = strategyRead(document);
  return protocolQueryRead({
    origin: 'saved',
    protocol_text: query_text,
    query_text,
    document,
    strategy_version: 1,
    saved_at: '2026-12-20T12:00:00Z',
    ...over,
  });
};
const typedText = protocolQueryRead({origin: 'typed', protocol_text: 'asthma, by hand'});
const WHEEZE = blocksStrategy(word('wheeze'));

interface SetUp {
  read?: ProtocolQueryRead;
  document?: StrategyDocument | null;
  canReview?: boolean;
  path?: string;
  before?: (protocol: ReturnType<typeof createProtocolServer>) => void;
}
function open({read = protocolQueryRead(), document = textStrategy('asthma'), canReview = true, path = STRATEGY_PATH, before}: SetUp = {}) {
  serveSearches(() => [], canReview);
  servePubmed();
  const api = serveStrategy(document && strategyRead(document), {canReview});
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: read.protocol_text});
  protocol.query.read = read;
  before?.(protocol);
  renderSearch(path, {protocol, read: canReview ? undefined : (stored) => ({...stored, can_edit: false})});
  return {api, protocol};
}

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const pane = () => screen.findByRole('complementary');
const line = async (words: string) => (await screen.findByText(words)).closest('[role="status"]') as HTMLElement;
const silent = () => {
  for (const words of [SAME, DIFFERENT, NOT_YET, UNREAD]) expect(screen.queryByText(words)).toBeNull();
};
const menu = async () => {
  await userEvent.click(await screen.findByRole('button', MENU));
  return within(await screen.findByRole('menu'));
};
const compareLink = () => screen.findByRole('button', COMPARE);
const choose = async (item: {name: string}) =>
  userEvent.click(item === COMPARE ? await compareLink() : (await menu()).getByRole('menuitem', item));
const confirm = async () =>
  userEvent.click(within(await screen.findByRole('alertdialog', USING)).getByRole('button', {name: 'Use it'}));
const back = () => act(async () => window.history.back());

describe('the state line', () => {
  it('state line, loading: no words until read', async () => {
    let answer = () => {};
    open({before: ({query}) => void (query.hold = new Promise<void>((resolve) => (answer = resolve)))});
    await pane();
    await wait(100);
    silent();
    answer();
    expect(await line(NOT_YET)).toBeVisible();
  });

  it('state line, empty: Not in the protocol yet', async () => {
    open();
    expect(await line(NOT_YET)).toBeVisible();
    expect(screen.queryByRole('button', MENU)).toBeNull();
  });

  it('state line, error: could not compare, and Try again reads', async () => {
    const {protocol} = open({before: ({query}) => void (query.fail = () => refusal(404, 'NOT_FOUND'))});
    const status = await line(UNREAD);
    protocol.query.fail = null;
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await line(NOT_YET)).toBe(status);
    // The button went as it was pressed.
    expect(status).toHaveFocus();
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('state line, no right: a viewer reads the same text', async () => {
    open({canReview: false, read: savedQuery(WHEEZE)});
    expect(await line(DIFFERENT)).toBeVisible();
  });

  it.each([
    ['same', savedQuery(textStrategy('asthma')), SAME],
    ['different', savedQuery(textStrategy('wheeze')), DIFFERENT],
    ['typed', protocolQueryRead({origin: 'typed', protocol_text: 'asthma'}), DIFFERENT],
  ])('same, different and typed each say theirs: %s', async (_, read, words) => {
    open({read});
    expect(await line(words)).toHaveTextContent(new RegExp(`^${words}$`));
    expect(screen.queryAllByRole('button', COMPARE)).toHaveLength(words === DIFFERENT ? 1 : 0);
  });

  it('the status container is there before the words and stays the same element', async () => {
    let answer = () => {};
    const {protocol} = open({
      read: savedQuery(textStrategy('asthma')),
      before: ({query}) => void (query.hold = new Promise<void>((resolve) => (answer = resolve))),
    });
    const inPane = within(await pane());
    // The records keep an empty status of their own; their region has its name once the check has answered.
    const records = await inPane.findByRole('region', {name: 'Records'});
    const empty = inPane
      .getAllByRole('status')
      .filter((status) => status.textContent === '' && !records.contains(status));
    expect(empty).toHaveLength(1);
    answer();
    expect(await line(SAME)).toBe(empty[0]);
    protocol.query.hold = null;
    await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' AND wheeze');
    expect(await line(DIFFERENT)).toBe(empty[0]);
  });

  it('an empty strategy and an empty protocol have nothing to say', async () => {
    const {protocol} = open({document: blocksStrategy()});
    await waitFor(() => expect(protocol.query.gets).toBe(1));
    await wait(50);
    silent();
  });

  it('typed text without a strategy: the start screen says Different and offers Compare', async () => {
    open({document: null, read: typedText});
    expect(await screen.findByRole('heading', {name: 'Start a search strategy'})).toBeVisible();
    expect(await line(DIFFERENT)).toBeVisible();
    expect(await compareLink()).toBeVisible();
  });

  it('so does a viewer read it under No strategy yet', async () => {
    open({document: null, read: typedText, canReview: false});
    expect(await screen.findByText('No strategy yet')).toBeVisible();
    expect(await line(DIFFERENT)).toBeVisible();
  });

  it('the start screen says nothing when the protocol has nothing', async () => {
    const {protocol} = open({document: null});
    await screen.findByRole('heading', {name: 'Start a search strategy'});
    await waitFor(() => expect(protocol.query.gets).toBe(1));
    await wait(50);
    silent();
  });

  it('the question changed is one line', async () => {
    open({read: savedQuery(textStrategy('asthma'), {question_changed: true})});
    const status = await line(SAME);
    expect(within(status).getAllByText(QUESTION)).toHaveLength(1);
  });

  it('the previous web (404) leaves the workspace usable', async () => {
    const {api, protocol} = open({
      document: blocksStrategy(word('asthma')),
      before: ({query}) => void (query.fail = () => refusal(404, 'NOT_FOUND')),
    });
    await line(UNREAD);
    await wait(1200);
    // A missing route is not asked again by itself.
    expect(protocol.query.gets).toBe(1);
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'wheeze{Enter}');
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(await screen.findByText(sentence(/^812 records on/))).toBeInTheDocument();
  });

  it('after a restore it is read again', async () => {
    const version: ProtocolVersionRead = {
      number: 3,
      origin: 'edit',
      author_id: 'u2',
      author_name: 'Ana Souza',
      author_is_member: true,
      agent_connection_id: null,
      agent_name: null,
      note: null,
      restored_from: null,
      protocol_revision: 1,
      changed_fields: ['review_title'],
      created_at: '2026-12-20T12:00:00Z',
    };
    const {protocol} = open({
      read: savedQuery(textStrategy('asthma')),
      before: (fake) => fake.externalWrite({review_title: 'Newer title'}),
    });
    const stored = {...protocol.read().document, review_title: 'Stored title'};
    server.use(
      http.get('*/api/v1/projects/p1/protocol/versions', () =>
        HttpResponse.json({ok: true, data: {items: [version], marks: [], next_before: null, screening_began_at: null}}),
      ),
      http.get('*/api/v1/projects/p1/protocol/versions/3', () =>
        HttpResponse.json({ok: true, data: {version, document: stored, changes: []}}),
      ),
    );
    await line(SAME);
    expect(protocol.query.gets).toBe(1);
    protocol.query.read = protocolQueryRead();
    await userEvent.click(screen.getByRole('button', {name: /^Versions/}));
    await userEvent.click(await screen.findByRole('button', {name: 'Restore v3'}));
    await screen.findByRole('list', {name: 'Changes the restore would make'});
    await userEvent.click(screen.getByRole('button', {name: 'Restore v3'}));
    await waitFor(() => expect(protocol.stored('review_title')).toBe('Stored title'));
    expect(await line(NOT_YET)).toBeInTheDocument();
    expect(protocol.query.gets).toBe(2);
  });
});

describe('Compare', () => {
  it('Compare shows both texts and returns the focus', async () => {
    open({read: savedQuery(textStrategy('wheeze'))});
    await choose(COMPARE);
    const dialog = within(await screen.findByRole('dialog', COMPARING));
    expect(dialog.getByLabelText('In the protocol')).toHaveValue('wheeze');
    expect(dialog.getByLabelText('In Search')).toHaveValue('asthma');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', COMPARE)).toHaveFocus());
  });

  it('a typed text offers Compare only', async () => {
    open({read: typedText});
    await choose(COMPARE);
    expect(screen.queryByRole('button', {...MENU, hidden: true})).toBeNull();
    expect(within(await screen.findByRole('dialog', COMPARING)).getByLabelText('In the protocol')).toHaveValue('asthma, by hand');
  });

  it('a viewer compares and cannot use it', async () => {
    open({read: savedQuery(WHEEZE), canReview: false});
    await choose(COMPARE);
    expect(screen.queryByRole('button', {...MENU, hidden: true})).toBeNull();
    expect(await screen.findByRole('dialog', COMPARING)).toBeVisible();
  });
});

describe("Use the protocol's strategy", () => {
  const known = [{kind: 'pmid', value: '1'}];
  const review = (name: string) => ({name, note: null, query_text: 'asthma', reviewed_on: '2026-12-01'});

  it("Use the protocol's strategy asks, then saves its document and keeps the known articles", async () => {
    const frozen = {...WHEEZE, known_articles: [{kind: 'pmid', value: '99'}]} as StrategyDocument;
    const {api, protocol} = open({read: savedQuery(frozen), document: textStrategy('asthma', {known_articles: known})});
    await choose(USE);
    expect(await screen.findByRole('alertdialog', USING)).toHaveTextContent(
      'It replaces the strategy in Search. Known articles stay.',
    );
    await wait(1000);
    expect(api.puts).toHaveLength(0);
    await confirm();
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(api.puts[0].document).toEqual({...WHEEZE, known_articles: known});
    expect(await line(SAME)).toBeInTheDocument();
    expect(screen.getByText('wheeze', {selector: 'li > span'})).toBeInTheDocument();
    // The menu goes with the difference: the focus is in the view, not lost.
    expect(document.body).not.toHaveFocus();
    expect(protocol.saves()).toHaveLength(0);
    await wait(1000);
    expect(api.puts).toHaveLength(1);
  });

  it('and keeps the current peer review', async () => {
    const frozen = {...WHEEZE, version: 2, peer_review: review('Frozen')} as StrategyDocument;
    const {api} = open({
      read: savedQuery(frozen),
      document: textStrategy('asthma', {version: 2, peer_review: review('Current')}),
    });
    await choose(USE);
    await confirm();
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(api.puts[0].document).toEqual({...WHEEZE, version: 2, peer_review: review('Current')});
  });

  it('keeps the frozen peer review when the current strategy has none', async () => {
    const frozen = {...WHEEZE, version: 2, peer_review: review('Frozen')} as StrategyDocument;
    const {api} = open({read: savedQuery(frozen), document: textStrategy('asthma')});
    await choose(USE);
    await confirm();
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(api.puts[0].document).toEqual(frozen);
  });

  it('a peer review over a frozen version 1 makes it version 2', async () => {
    const {api} = open({
      read: savedQuery(WHEEZE),
      document: textStrategy('asthma', {version: 2, peer_review: review('Current')}),
    });
    await choose(USE);
    await confirm();
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(api.puts[0].document).toMatchObject({version: 2, peer_review: review('Current')});
  });

  it('with no strategy in Search it goes in as it is, and the view keeps the focus', async () => {
    const frozen = {...WHEEZE, known_articles: known} as StrategyDocument;
    const {api} = open({read: savedQuery(frozen), document: null});
    await choose(USE);
    await confirm();
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(api.puts[0]).toEqual({row_version: null, document: frozen});
    await waitFor(() => expect(document.body).not.toHaveFocus());
  });

  it('is off while a conflict waits', async () => {
    const {api} = open({read: savedQuery(WHEEZE)});
    await line(DIFFERENT);
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' mine');
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await menu()).getByRole('menuitem', USE)).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['Compare', COMPARE, 'dialog'],
    ["Use the protocol's strategy", USE, 'alertdialog'],
  ])('neither dialog stands over the document after Back: %s', async (_, item, role) => {
    open({read: savedQuery(WHEEZE), path: DOCUMENT_PATH});
    await screen.findByLabelText('Title');
    await userEvent.click(screen.getByRole('button', {name: 'Strategy view'}));
    await choose(item);
    await screen.findByRole(role);
    await back();
    expect(await screen.findByLabelText('Title')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole(role)).toBeNull());
  });
});
