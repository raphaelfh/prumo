/** A question of Save to protocol that waits while something moves: the page, the protocol, or the strategy. */
import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn()}}));

import {queryDefaultOptions} from '@/lib/query-client';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import type {ProtocolQueryRead, StrategyRead} from '@/services/strategyService';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  lostAnswer,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const DATABASES = 'protocol_metadata.databases';
const FROM = 'protocol_metadata.search_date_from';
const LANGUAGES = 'protocol_metadata.language_restrictions';
const QUERY = '("asthma"[tiab])';
const TYPED = 'typed by hand';
const TYPED_TITLE = {name: 'The protocol already has a search strategy'};
const CLASH_TITLE = {name: 'The protocol has other values'};
const KEEP_AND_ADD = {name: 'Keep the text and add the query'};
const SAVED = 'Saved to the protocol.';
const LATER = {timeout: 3000};

const since = (from_date: string, reason = 'New drug', over: object = {}): StrategyDocument => {
  const document = blocksStrategy(word('asthma')) as BlocksStrategy;
  return {...document, limits: {...document.limits, dates: {from_date, to_date: null, reason}}, ...over} as StrategyDocument;
};

type Values = NonNullable<Parameters<typeof createProtocolServer>[0]>;
interface SetUp {
  strategy?: StrategyRead;
  /** Typed by hand unless a test says otherwise. */
  text?: string;
  values?: Values;
  query?: ProtocolQueryRead;
  before?: (protocol: ReturnType<typeof createProtocolServer>) => void;
}
function open({strategy = strategyRead(blocksStrategy(word('asthma'))), text = TYPED, values = {}, query, before}: SetUp = {}) {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategy);
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: text, ...values});
  protocol.query.read = query ?? protocolQueryRead(text ? {origin: 'typed', protocol_text: text} : {});
  protocol.search.strategy = () => api.stored;
  before?.(protocol);
  renderSearch(STRATEGY_PATH, {protocol, queries: queryDefaultOptions.queries});
  return {api, protocol, posts: protocol.search.posts};
}

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const saveButton = () => screen.getByRole('button', {name: 'Save to protocol'});
const ready = async () => {
  await screen.findByRole('button', {name: 'Save to protocol'});
  await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled', 'true'), LATER);
};
const saveNow = async () => {
  await ready();
  await userEvent.click(saveButton());
};
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const dialog = async (title: {name: string}) => within(await screen.findByRole('dialog', title));
const noDialog = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
/** What the dialog shows of a field, as [Now, New]. */
const sides = (view: Awaited<ReturnType<typeof dialog>>, field: string) => {
  const row = within(view.getByRole('group', {name: field}));
  return ['Now', 'New'].map((name) => row.getByRole('group', {name}).querySelectorAll('p')[1].textContent);
};
const choose = async (view: Awaited<ReturnType<typeof dialog>>, name = 'Replace') =>
  userEvent.click(view.getByRole('button', {name}));
const gate = () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  return {hold, release: () => act(async () => release())};
};
const addDatabase = async (name: string) => {
  await press('Edit where and when to search');
  const panel = await dialog({name: 'Where and when to search'});
  await userEvent.type(panel.getByLabelText('Databases'), `${name}{Enter}`);
  await userEvent.click(panel.getByRole('button', {name: 'Done'}));
  await noDialog();
};
const headerSave = () => within(screen.getByRole('banner')).findByRole('button', {name: 'Save'});

beforeEach(() => vi.clearAllMocks());
// Before the unmount, which would send what a test left unsaved into the next one.
afterEach(() => clearAllStrategyDrafts());

const FAILED = 'Could not save to the protocol. Try again.';
/** Also from under an open dialog. */
const go = (view: string) => fireEvent.click(screen.getByRole('button', {name: view, hidden: true}));
const readAgain = () => act(async () => void window.dispatchEvent(new Event('visibilitychange')));
const addTerm = async (text: string) =>
  userEvent.type(await screen.findByRole('textbox', {name: 'Add a word or a phrase'}), `${text}{Enter}`);
const typedDate = {strategy: strategyRead(since('2010-01-01')), text: '', values: {[FROM]: '1999-01-01'}};
const savedAs = (document: StrategyDocument, protocol_text: string, strategy_version = 1) => {
  const {query_text} = strategyRead(document);
  return protocolQueryRead({
    origin: 'saved',
    protocol_text,
    query_text,
    document,
    strategy_version,
    saved_at: '2026-12-20T12:00:00Z',
  });
};

describe('edits of the page that change while a question waits', () => {
  it('another field edited since is asked about, with the value it would write over', async () => {
    const strategy = strategyRead(textStrategy('asthma'));
    const {protocol, posts} = open({strategy, text: '', values: {[DATABASES]: ['A'], [LANGUAGES]: 'First'}});
    await ready();
    await addDatabase('B');
    protocol.externalWrite({[DATABASES]: ['Y'], [LANGUAGES]: 'Theirs'});
    await saveNow();
    expect(sides(await dialog(CLASH_TITLE), 'Databases')).toEqual(['Y', 'A, B']);
    go('Document view');
    await noDialog();
    fireEvent.change(await screen.findByLabelText('Languages'), {target: {value: 'Mine'}});
    go('Strategy view');
    await choose(await dialog(CLASH_TITLE));
    await waitFor(async () => expect(sides(await dialog(CLASH_TITLE), 'Languages')).toEqual(['Theirs', 'Mine']));
    expect(sides(await dialog(CLASH_TITLE), 'Databases')).toEqual(['Y', 'A, B']);
    expect(protocol.stored(LANGUAGES)).toBe('Theirs');
    expect(posts[1]).toMatchObject({base_version: 3, keep: []});
    await choose(await dialog(CLASH_TITLE));
    await screen.findByText(SAVED);
    expect(protocol.stored(LANGUAGES)).toBe('Mine');
    expect(protocol.stored(DATABASES)).toEqual(['A', 'B']);
  });

  it('a kept field set back to its first value is stored after the question too', async () => {
    const {protocol, posts} = open({values: {[DATABASES]: ['A']}});
    await ready();
    await addDatabase('B');
    protocol.externalWrite({[DATABASES]: ['Y']});
    await userEvent.click(await headerSave());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    protocol.failSaves('network');
    await press('Keep mine');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await press('Edit where and when to search');
    const panel = await dialog({name: 'Where and when to search'});
    await userEvent.click(within(panel.getByText('B').closest('li') as HTMLElement).getByRole('button'));
    await userEvent.click(panel.getByRole('button', {name: 'Done'}));
    await noDialog();
    await saveNow();
    await choose(await dialog(TYPED_TITLE));
    await screen.findByText(SAVED);
    expect(posts[1]).toMatchObject({base_version: 4, fields: {protocol_metadata: {databases: ['A']}}});
    expect(protocol.stored(DATABASES)).toEqual(['A']);
  });

  it('a text typed since in the page is not written over: the answer sends nothing, and the pane says why', async () => {
    const {protocol, posts} = open();
    await saveNow();
    await dialog(TYPED_TITLE);
    go('Document view');
    await noDialog();
    fireEvent.change(await screen.findByLabelText('Search strategy'), {target: {value: 'mine'}});
    go('Strategy view');
    await choose(await dialog(TYPED_TITLE));
    await noDialog();
    expect(await screen.findByText('Save or discard your edits first.')).toBeVisible();
    await wait(50);
    expect(posts).toHaveLength(1);
    expect(protocol.stored('search_strategy')).toBe(TYPED);
  });
});

describe('what the dialog says will be written', () => {
  const IF_SAVED = 'If this text holds a query saved before, New takes its place and the rest stays; if not, ';

  it('after Keep the text and add the query, over a plain text: the query, and where it goes', async () => {
    const {protocol} = open();
    await saveNow();
    const first = await dialog(TYPED_TITLE);
    protocol.externalWrite({search_strategy: 'second text'});
    await choose(first, KEEP_AND_ADD.name);
    const after = `second text\n\nPubMed strategy:\n${QUERY}`;
    const view = await dialog(CLASH_TITLE);
    expect(sides(view, 'Search strategy')).toEqual(['second text', QUERY]);
    expect(view.getByText(`${IF_SAVED}New is added under the text.`)).toBeVisible();
    await choose(view);
    await screen.findByText(SAVED);
    expect(protocol.stored('search_strategy')).toBe(after);
  });

  it.each([
    ['Replace', 'New replaces the whole text.', QUERY],
    [KEEP_AND_ADD.name, 'New is added under the text.', `plain\n\nPubMed strategy:\n${QUERY}`],
  ])('after %s, a colleague put a saved query there: the same words are true of it and of a plain text', async (choice, ifNot, overPlain) => {
    const old = blocksStrategy(word('wheeze'));
    const {query_text} = strategyRead(old);
    for (const [theirs, stored] of [
      [`A note\n${query_text}`, `A note\n${QUERY}`],
      ['plain', overPlain],
    ]) {
      // The protocol held the older strategy, and somebody has typed over it since.
      const {protocol} = open({text: query_text, query: savedAs(old, query_text)});
      await ready();
      protocol.externalWrite({search_strategy: TYPED});
      await saveNow();
      const first = await dialog(TYPED_TITLE);
      protocol.externalWrite({search_strategy: theirs});
      await choose(first, choice);
      const view = await dialog(CLASH_TITLE);
      expect(sides(view, 'Search strategy')).toEqual([theirs, QUERY]);
      expect(view.getByText(IF_SAVED + ifNot)).toBeVisible();
      await choose(view);
      await screen.findByText(SAVED);
      expect(protocol.stored('search_strategy')).toBe(stored);
      clearAllStrategyDrafts();
      cleanup();
    }
  });

  it('the query without the line breaks around it, which are not written, and nothing about a blank text', async () => {
    const old = textStrategy('old');
    const {protocol} = open({strategy: strategyRead(textStrategy('\nasthma\n')), text: 'old', query: savedAs(old, 'old')});
    await ready();
    protocol.externalWrite({search_strategy: ''});
    await saveNow();
    const view = await dialog(CLASH_TITLE);
    expect(sides(view, 'Search strategy')).toEqual(['Empty', 'asthma']);
    expect(view.queryByText(/^If this text holds/)).toBeNull();
    await choose(view);
    await screen.findByText(SAVED);
    expect(protocol.stored('search_strategy')).toBe('asthma');
  });

  it('over a text that holds a saved query, the query alone, and that the text around it stays', async () => {
    const old = blocksStrategy(word('wheeze'));
    const {query_text} = strategyRead(old);
    const {protocol} = open({text: query_text, query: savedAs(old, query_text)});
    await ready();
    protocol.externalWrite({search_strategy: `A note\n${query_text}`});
    await saveNow();
    const view = await dialog(CLASH_TITLE);
    expect(sides(view, 'Search strategy')).toEqual([`A note\n${query_text}`, QUERY]);
    expect(view.getByText(`${IF_SAVED}you are asked what to do with it.`)).toBeVisible();
    await choose(view);
    await screen.findByText(SAVED);
    expect(protocol.stored('search_strategy')).toBe(`A note\n${QUERY}`);
  });

  it('the newest date a colleague stored, beside a typed text', async () => {
    const {protocol} = open(typedDate);
    await saveNow();
    protocol.externalWrite({[FROM]: '1985-01-01'});
    await choose(await dialog(CLASH_TITLE));
    await waitFor(async () => expect(sides(await dialog(CLASH_TITLE), 'Search from')).toEqual(['1985-01-01', '2010-01-01']));
    protocol.externalWrite({search_strategy: 'typed late'});
    await choose(await dialog(CLASH_TITLE));
    expect(sides(await dialog(TYPED_TITLE), 'Search from')).toEqual(['1985-01-01', '2010-01-01']);
  });
});

describe('what is said after a save', () => {
  it('that the person changed the strategy themselves', async () => {
    const {api, posts, protocol} = open();
    await ready();
    const {hold, release} = gate();
    protocol.search.hold = hold;
    await saveNow();
    await waitFor(() => expect(posts).toHaveLength(1));
    await addTerm('wheeze');
    await waitFor(() => expect(api.stored?.row_version).toBe(2), LATER);
    await release();
    protocol.search.hold = null;
    await choose(await dialog(TYPED_TITLE));
    expect(await screen.findByText('You changed the strategy since. Save again.')).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(/^Someone changed/)).toBeNull();
    expect(protocol.stored('search_strategy')).toBe(TYPED);
  });

  it('"Saved" goes once the protocol has another version', async () => {
    const {protocol} = open({text: ''});
    await saveNow();
    await screen.findByText(SAVED);
    protocol.externalWrite({search_strategy: 'restored'});
    protocol.query.read = protocolQueryRead({origin: 'typed', protocol_text: 'restored'});
    await readAgain();
    await waitFor(() => expect(screen.queryByText(SAVED)).toBeNull());
  });

  it('a save whose answer was lost but was stored ends as nothing to save', async () => {
    const {protocol} = open({text: ''});
    protocol.search.fail = () => {
      protocol.externalWrite({search_strategy: QUERY});
      protocol.query.read = savedAs(blocksStrategy(word('asthma')), QUERY);
      return lostAnswer();
    };
    await saveNow();
    expect(await screen.findByText('Nothing to save.')).toBeVisible();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('a failure goes with the next edit of the strategy', async () => {
    const {protocol} = open({text: ''});
    protocol.search.fail = lostAnswer;
    await saveNow();
    await screen.findByText(FAILED);
    await addTerm('wheeze');
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('a failure is said also when the strategy changed while the request ran, and goes with the next edit', async () => {
    const {api, posts, protocol} = open({text: ''});
    await ready();
    const {hold, release} = gate();
    protocol.search.hold = hold;
    protocol.search.fail = () => HttpResponse.json({ok: false, error: {code: 'BAD_GATEWAY', message: 'x'}}, {status: 502});
    await saveNow();
    await waitFor(() => expect(posts).toHaveLength(1));
    await addTerm('wheeze');
    await release();
    expect(await screen.findByText(FAILED)).toHaveAttribute('role', 'alert');
    // Its own save is no change of the person's.
    await waitFor(() => expect(api.stored?.row_version).toBe(2), LATER);
    await wait(50);
    expect(screen.getByText(FAILED)).toBeVisible();
    await addTerm('cough');
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('a failure goes as Save is pressed again, also when that asks first', async () => {
    const {protocol} = open(typedDate);
    protocol.search.fail = lostAnswer;
    await saveNow();
    await choose(await dialog(CLASH_TITLE));
    await screen.findByText(FAILED);
    await saveNow();
    await dialog(CLASH_TITLE);
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('Record amendment waits while a field of the protocol waits for a choice', async () => {
    const {protocol} = open({text: '', before: (fake) => fake.externalMark('final')});
    await saveNow();
    await screen.findByText('This change is not yet an amendment.');
    const link = () => within(screen.getByRole('complementary')).getByRole('button', {name: 'Record amendment'});
    expect(link()).not.toHaveAttribute('aria-disabled', 'true');
    go('Document view');
    fireEvent.change(await screen.findByLabelText('Title'), {target: {value: 'Mine'}});
    go('Strategy view');
    server.use(http.patch('*/api/v1/projects/p1/protocol', () => new Promise<Response>(() => {})));
    await userEvent.click(await headerSave());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await userEvent.keyboard('{Escape}');
    await noDialog();
    expect(link()).toHaveAttribute('aria-disabled', 'true');
    expect(protocol.marks()).toEqual(['final']);
  });
});
