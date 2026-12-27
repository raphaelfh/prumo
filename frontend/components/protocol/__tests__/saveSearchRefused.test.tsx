/** Save to protocol when the protocol, or the strategy, has something else: what is asked, and what each answer sends. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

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
  clickTwice,
  lostAnswer,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  STRATEGY_URL,
  strategyRead,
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
const wrote = (search_date_from: string) => ({search_date_from, search_date_to: null, language_restrictions: null});

type Values = NonNullable<Parameters<typeof createProtocolServer>[0]>;
interface SetUp {
  strategy?: StrategyRead;
  /** Typed by hand unless a test says otherwise. */
  text?: string;
  values?: Values;
  query?: ProtocolQueryRead;
}
function open({strategy = strategyRead(blocksStrategy(word('asthma'))), text = TYPED, values = {}, query}: SetUp = {}) {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategy);
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: text, ...values});
  protocol.query.read = query ?? protocolQueryRead(text ? {origin: 'typed', protocol_text: text} : {});
  protocol.search.strategy = () => api.stored;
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

describe('a text typed by hand', () => {
  it('typed text is shown beside the query, and nothing is written before the choice', async () => {
    const {protocol, posts} = open();
    await saveNow();
    const view = await dialog(TYPED_TITLE);
    expect(sides(view, 'Search strategy')).toEqual([TYPED, QUERY]);
    expect(view.getAllByRole('button').map((one) => one.textContent).slice(0, 3)).toEqual([
      'Cancel',
      'Keep the text and add the query',
      'Replace',
    ]);
    expect(posts).toHaveLength(1);
    expect(protocol.stored('search_strategy')).toBe(TYPED);
    expect(screen.queryByRole('alert', {hidden: true})).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('Replace over typed text speaks for the first request', async () => {
    const {protocol, posts} = open();
    await ready();
    protocol.externalWrite({review_title: 'Theirs'});
    await saveNow();
    await choose(await dialog(TYPED_TITLE));
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({
      base_version: 3,
      placement: 'replace',
      keep: [{key: 'search_strategy', current: TYPED}],
      strategy_version: 1,
    });
    expect(protocol.stored('search_strategy')).toBe(QUERY);
    expect(protocol.stored('review_title')).toBe('Theirs');
    await waitFor(() => expect(saveButton()).toHaveFocus());
  });

  it('databases and text both changed since the read: Replace asks about the databases too', async () => {
    const {protocol, posts} = open({values: {[DATABASES]: ['A']}});
    await ready();
    await addDatabase('B');
    const theirs = 'typed by a colleague';
    protocol.externalWrite({[DATABASES]: ['Y'], search_strategy: theirs});
    await saveNow();
    const first = await dialog(TYPED_TITLE);
    expect(sides(first, 'Search strategy')).toEqual([theirs, QUERY]);
    await choose(first);
    const second = await dialog(CLASH_TITLE);
    expect(sides(second, 'Databases')).toEqual(['Y', 'A, B']);
    expect(second.queryByRole('button', KEEP_AND_ADD)).toBeNull();
    expect(protocol.stored(DATABASES)).toEqual(['Y']);
    expect(protocol.stored('search_strategy')).toBe(theirs);
    await choose(second);
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(3);
    expect(posts[2]).toMatchObject({
      base_version: 4,
      placement: 'replace',
      keep: [
        {key: 'search_strategy', current: theirs},
        {key: DATABASES, current: ['Y']},
      ],
    });
    expect(protocol.stored(DATABASES)).toEqual(['A', 'B']);
    expect(protocol.stored('search_strategy')).toBe(QUERY);
  });

  it('the same with a clean page, which has adopted the newer read', async () => {
    const {protocol, posts} = open({strategy: strategyRead(since('2010-01-01'))});
    await ready();
    protocol.externalWrite({[FROM]: '1999-01-01'});
    await saveNow();
    const first = await dialog(TYPED_TITLE);
    await choose(first);
    const second = await dialog(CLASH_TITLE);
    expect(posts[1].base_version).toBe(3);
    expect(sides(second, 'Search from')).toEqual(['1999-01-01', '2010-01-01']);
    expect(protocol.stored(FROM)).toBe('1999-01-01');
    await choose(second);
    await screen.findByText(SAVED);
    expect(posts[2]).toMatchObject({base_version: 4, placement: 'replace'});
    expect(protocol.stored(FROM)).toBe('2010-01-01');
  });

  it('Keep the text and add the query sends append', async () => {
    const {protocol, posts} = open();
    await saveNow();
    await choose(await dialog(TYPED_TITLE), KEEP_AND_ADD.name);
    await screen.findByText(SAVED);
    expect(posts[1]).toMatchObject({base_version: 3, placement: 'append', keep: [{key: 'search_strategy', current: TYPED}]});
    expect(protocol.stored('search_strategy')).toBe(`${TYPED}\n\nPubMed strategy:\n${QUERY}`);
  });

  it('the second question starts on Cancel: Enter replaces nothing', async () => {
    // As in a browser: a dialog that closes fades out first, and the next question finds it still there.
    const real = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = real(element, pseudo);
      if (!element.hasAttribute('data-state')) return style;
      return new Proxy(style, {
        get(of, name) {
          if (name === 'animationName') return element.getAttribute('data-state');
          const value: unknown = Reflect.get(of, name, of);
          return typeof value === 'function' ? value.bind(of) : value;
        },
      });
    });
    onTestFinished(() => styles.mockRestore());
    const {protocol, posts} = open({strategy: strategyRead(since('2010-01-01')), values: {[FROM]: '1999-01-01'}});
    await saveNow();
    const first = await dialog(CLASH_TITLE);
    first.getByRole('button', {name: 'Replace'}).focus();
    await userEvent.keyboard('{Enter}');
    const second = await dialog(TYPED_TITLE);
    await waitFor(() => expect(second.getByRole('button', {name: 'Cancel'})).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await wait(50);
    expect(posts.map(({placement}) => placement)).toEqual([null]);
    expect(protocol.stored('search_strategy')).toBe(TYPED);
  });

  it('append refused again offers Replace only', async () => {
    const {protocol, posts} = open({text: 'x'.repeat(200_000)});
    await saveNow();
    await choose(await dialog(TYPED_TITLE), KEEP_AND_ADD.name);
    await waitFor(() => expect(posts).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('dialog', TYPED_TITLE)).toBeVisible());
    const again = await dialog(TYPED_TITLE);
    await waitFor(() => expect(again.queryByRole('button', KEEP_AND_ADD)).toBeNull());
    await choose(again);
    await screen.findByText(SAVED);
    expect(posts.map(({placement}) => placement)).toEqual([null, 'append', 'replace']);
    expect(protocol.stored('search_strategy')).toBe(QUERY);
  });

  it('a clash after Replace asks again and keeps the placement', async () => {
    const {protocol, posts} = open();
    await saveNow();
    const first = await dialog(TYPED_TITLE);
    protocol.externalWrite({search_strategy: 'second text'});
    await choose(first);
    const second = await dialog(CLASH_TITLE);
    expect(sides(second, 'Search strategy')).toEqual(['second text', QUERY]);
    protocol.externalWrite({search_strategy: 'third text'});
    await choose(second);
    await waitFor(() => expect(posts).toHaveLength(3));
    await waitFor(async () => expect(sides(await dialog(CLASH_TITLE), 'Search strategy')).toEqual(['third text', QUERY]));
    expect(protocol.stored('search_strategy')).toBe('third text');
    await choose(await dialog(CLASH_TITLE));
    await screen.findByText(SAVED);
    expect(posts.map(({base_version, placement}) => [base_version, placement])).toEqual([
      [3, null],
      [3, 'replace'],
      [4, 'replace'],
      [5, 'replace'],
    ]);
    // One entry a key, the newest.
    expect(posts[3].keep).toEqual([{key: 'search_strategy', current: 'third text'}]);
    expect(protocol.stored('search_strategy')).toBe(QUERY);
  });

  it('Cancel returns the focus and writes nothing', async () => {
    const {protocol, posts} = open();
    await saveNow();
    await choose(await dialog(TYPED_TITLE), 'Cancel');
    await noDialog();
    await waitFor(() => expect(saveButton()).toHaveFocus());
    await wait(50);
    expect(posts).toHaveLength(1);
    expect(protocol.stored('search_strategy')).toBe(TYPED);
    expect(screen.queryByRole('alert')).toBeNull();
    // Asked again, it begins again.
    await saveNow();
    await dialog(TYPED_TITLE);
    expect(posts[1]).toMatchObject({placement: null, keep: []});
  });

  it('two presses of Replace send one request', async () => {
    const {posts} = open();
    await saveNow();
    await clickTwice((await dialog(TYPED_TITLE)).getByRole('button', {name: 'Replace'}));
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(2);
  });

  it('a refusal that comes while the document is on screen opens no dialog there, and waits in Search', async () => {
    const {protocol, posts} = open();
    await ready();
    const {hold, release} = gate();
    protocol.search.hold = hold;
    await saveNow();
    await waitFor(() => expect(posts).toHaveLength(1));
    await press('Document view');
    await release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    await wait(50);
    expect(screen.queryByRole('dialog')).toBeNull();
    await press('Strategy view');
    const view = await dialog(TYPED_TITLE);
    expect(sides(view, 'Search strategy')).toEqual([TYPED, QUERY]);
    await choose(view);
    await screen.findByText(SAVED);
  });
});

describe('dates and languages typed by hand', () => {
  const strategy = strategyRead(since('2010-01-01'));
  const typedDate = {strategy, text: '', values: {[FROM]: '1999-01-01'}};

  it('hand-typed dates are asked about before anything is sent', async () => {
    const {protocol, posts} = open(typedDate);
    await saveNow();
    const view = await dialog(CLASH_TITLE);
    expect(sides(view, 'Search from')).toEqual(['1999-01-01', '2010-01-01']);
    expect(view.queryByRole('button', KEEP_AND_ADD)).toBeNull();
    await wait(50);
    expect(posts).toHaveLength(0);
    await choose(view, 'Cancel');
    await noDialog();
    await waitFor(() => expect(saveButton()).toHaveFocus());
    expect(posts).toHaveLength(0);
    await saveNow();
    await choose(await dialog(CLASH_TITLE));
    await screen.findByText(SAVED);
    expect(posts).toEqual([{base_version: 3, fields: {}, note: null, keep: [], strategy_version: 1, placement: null}]);
    expect(protocol.stored(FROM)).toBe('2010-01-01');
  });

  it('a date changed since the question is a clash', async () => {
    const {protocol, posts} = open(typedDate);
    await saveNow();
    const view = await dialog(CLASH_TITLE);
    protocol.externalWrite({[FROM]: '1985-01-01'});
    await choose(view);
    await waitFor(async () => expect(sides(await dialog(CLASH_TITLE), 'Search from')).toEqual(['1985-01-01', '2010-01-01']));
    expect(posts).toHaveLength(1);
    expect(protocol.stored(FROM)).toBe('1985-01-01');
  });

  it('dates an earlier save wrote are replaced without a question', async () => {
    const earlier = since('1999-01-01');
    const {query_text} = strategyRead(earlier);
    const {protocol, posts} = open({
      strategy: {...strategy, row_version: 2},
      text: query_text,
      values: {[FROM]: '1999-01-01'},
      query: protocolQueryRead({
        origin: 'saved',
        protocol_text: query_text,
        query_text,
        document: earlier,
        strategy_version: 1,
        written: wrote('1999-01-01'),
        saved_at: '2026-12-20T12:00:00Z',
      }),
    });
    await saveNow();
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(1);
    expect(protocol.stored(FROM)).toBe('2010-01-01');
  });

  it('hand-typed dates stand beside a typed text too', async () => {
    const {posts} = open({strategy, values: {[FROM]: '1999-01-01'}});
    await saveNow();
    await choose(await dialog(CLASH_TITLE));
    const view = await dialog(TYPED_TITLE);
    expect(posts).toHaveLength(1);
    expect(sides(view, 'Search strategy')).toEqual([TYPED, QUERY]);
    expect(sides(view, 'Search from')).toEqual(['1999-01-01', '2010-01-01']);
  });

  it.each([undefined, null])('without protocol_fields nothing is asked: %s', async (protocol_fields) => {
    const {posts} = open({...typedDate, strategy: {...strategy, protocol_fields}});
    await saveNow();
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(1);
  });

  it('a limit the strategy no longer has is shown as Empty', async () => {
    const earlier = since('1999-01-01');
    const bare = strategyRead(blocksStrategy(word('asthma')), 2);
    const {protocol} = open({
      strategy: bare,
      text: bare.query_text,
      values: {[FROM]: '1985-01-01', [LANGUAGES]: 'Hand typed'},
      query: protocolQueryRead({
        origin: 'saved',
        protocol_text: bare.query_text,
        query_text: bare.query_text,
        document: earlier,
        strategy_version: 1,
        written: wrote('1999-01-01'),
        saved_at: '2026-12-20T12:00:00Z',
      }),
    });
    await ready();
    // Back to what the earlier save wrote, since this page read it: the server would clear it.
    protocol.externalWrite({[FROM]: '1999-01-01'});
    await saveNow();
    const view = await dialog(CLASH_TITLE);
    expect(sides(view, 'Search from')).toEqual(['1999-01-01', 'Empty']);
    await choose(view);
    await screen.findByText(SAVED);
    expect(protocol.stored(FROM)).toBe('');
    expect(protocol.stored(LANGUAGES)).toBe('Hand typed');
  });
});

describe('a strategy that changed', () => {
  const mine = since('2010-01-01');
  const reused = [{kind: 'review', note: 'From theirs', reference: 'Ana 2020'}];
  const SAID = 'Ana changed the strategy. Read it and save again.';
  const theirs = (document: StrategyDocument): StrategyRead => ({...strategyRead(document, 2), updated_by_name: 'Ana'});

  it('a strategy that changed is sent again only when query and limits are the same: the same', async () => {
    const {api, protocol, posts} = open({strategy: strategyRead(mine), values: {[FROM]: '1999-01-01'}});
    await saveNow();
    await choose(await dialog(CLASH_TITLE));
    const view = await dialog(TYPED_TITLE);
    api.stored = theirs(since('2010-01-01', 'New drug', {reused}));
    await choose(view);
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(3);
    expect(posts[2]).toEqual({...posts[1], strategy_version: 2});
    expect(posts[2]).toMatchObject({base_version: 3, placement: 'replace'});
    expect(protocol.stored('search_strategy')).toBe(QUERY);
  });

  it.each([
    ['another field of the search', 'Databases'],
    ['the search strategy itself', 'Search strategy'],
  ])('a strategy that changed is not sent again over edits made meanwhile: %s', async (_, field) => {
    const {api, protocol, posts} = open({text: '', values: {[DATABASES]: ['A']}});
    await ready();
    api.stored = theirs(blocksStrategy(word('asthma')));
    const {hold, release} = gate();
    protocol.search.hold = hold;
    await saveNow();
    await waitFor(() => expect(posts).toHaveLength(1));
    if (field === 'Databases') await addDatabase('B');
    else {
      await press('Document view');
      fireEvent.change(await screen.findByLabelText(field), {target: {value: 'mine'}});
      await press('Strategy view');
    }
    await release();
    const EDITED = 'You edited the protocol while it was being saved. Check your edits and save again.';
    if (field === 'Databases') expect(await screen.findByText(EDITED)).toHaveAttribute('role', 'alert');
    // The reason that Save is off says what to do next: one step, not two.
    else expect(await screen.findByText('Save or discard your edits first.')).toBeVisible();
    await wait(50);
    if (field !== 'Databases') expect(screen.queryByText(EDITED)).toBeNull();
    expect(posts).toHaveLength(1);
    expect(protocol.stored('search_strategy')).toBe('');
    expect(protocol.stored(DATABASES)).toEqual(['A']);
    // Stored with the page's own Save, there are no edits left to check.
    await userEvent.click(await within(screen.getByRole('banner')).findByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await noDialog();
    await waitFor(() => expect(screen.queryByText('Save or discard your edits first.')).toBeNull());
    expect(screen.queryByText(EDITED)).toBeNull();
  });

  it("a strategy that changed is sent again when only a colleague's edit reached the page meanwhile", async () => {
    const {api, protocol, posts} = open({text: '', values: {[DATABASES]: ['A']}});
    await ready();
    api.stored = theirs(blocksStrategy(word('asthma')));
    const {hold, release} = gate();
    protocol.search.hold = hold;
    await saveNow();
    await waitFor(() => expect(posts).toHaveLength(1));
    protocol.externalWrite({[DATABASES]: ['Y']});
    await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    await wait(50);
    const answer = api.hold();
    await release();
    await wait(50);
    await act(async () => answer());
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(screen.queryByText(/^You edited the protocol/)).toBeNull();
    await screen.findByText(SAVED);
    expect(protocol.stored(DATABASES)).toEqual(['Y']);
  });

  it.each([
    ['another query', {...blocksStrategy(word('wheeze'))} as StrategyDocument],
    ['another reason', since('2010-01-01', 'Another reason')],
  ])('a strategy that changed is sent again only when query and limits are the same: %s', async (_, document) => {
    const {api, protocol, posts} = open({strategy: strategyRead(mine), text: ''});
    await ready();
    api.stored = theirs(document);
    await saveNow();
    expect(await screen.findByText(SAID)).toHaveAttribute('role', 'alert');
    expect(posts).toHaveLength(1);
    expect(protocol.stored('search_strategy')).toBe('');
    // The new strategy is on screen: the next press sends it.
    await saveNow();
    await screen.findByText(SAVED);
    expect(screen.queryByText(SAID)).toBeNull();
    expect(posts[1]).toMatchObject({strategy_version: 2, placement: null, keep: []});
  });

  it('nobody known is Someone', async () => {
    const {api} = open({text: ''});
    await ready();
    api.stored = {...theirs(blocksStrategy(word('wheeze'))), updated_by_name: null};
    await saveNow();
    expect(await screen.findByText('Someone changed the strategy. Read it and save again.')).toBeVisible();
  });

  it('a second change is not chased', async () => {
    const {api, protocol, posts} = open({text: ''});
    await ready();
    // Saved again, the same, just before each request arrives.
    protocol.search.strategy = () => {
      api.stored = {...(api.stored as StrategyRead), row_version: (api.stored as StrategyRead).row_version + 1, updated_by_name: 'Ana'};
      return api.stored;
    };
    await saveNow();
    expect(await screen.findByText(SAID)).toHaveAttribute('role', 'alert');
    await wait(50);
    expect(posts.map(({strategy_version}) => strategy_version)).toEqual([1, 2]);
    expect(protocol.stored('search_strategy')).toBe('');
  });

  it('a strategy that cannot be read again is a failure', async () => {
    const {api, posts} = open({text: ''});
    await ready();
    api.stored = theirs(blocksStrategy(word('wheeze')));
    server.use(http.get(STRATEGY_URL, lostAnswer));
    await saveNow();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save to the protocol. Try again.');
    expect(posts).toHaveLength(1);
  });

  it('with the page gone it is told, and not sent again', async () => {
    const {api, protocol, posts} = open({text: ''});
    await ready();
    api.stored = theirs(blocksStrategy(word('asthma')));
    const {hold, release} = gate();
    protocol.search.hold = hold;
    await saveNow();
    await waitFor(() => expect(posts).toHaveLength(1));
    await press('Sources view');
    await release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    await wait(50);
    expect(posts).toHaveLength(1);
  });
});

it('a page left while the strategy is read again sends nothing more, and is told', async () => {
  const {api, posts} = open({text: ''});
  await ready();
  api.stored = {...(api.stored as StrategyRead), row_version: 2};
  const reads = api.gets;
  const release = api.hold();
  await saveNow();
  await waitFor(() => expect(api.gets).toBe(reads + 1));
  await press('Sources view');
  await act(async () => release());
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  await wait(50);
  expect(posts).toHaveLength(1);
});

it("the page's own edits outlive every answer", async () => {
  const {api, protocol} = open();
  await ready();
  await press('Document view');
  fireEvent.change(await screen.findByLabelText('Title'), {target: {value: 'A new title'}});
  await press('Strategy view');
  await userEvent.click(await headerSave());
  const saving = within(await screen.findByRole('dialog'));
  await userEvent.type(saving.getByRole('textbox', {name: /^What changed/}), 'My note');
  await userEvent.click(saving.getByRole('button', {name: 'Cancel'}));
  await noDialog();

  // Refused and cancelled, changed by somebody, then replaced.
  await saveNow();
  await choose(await dialog(TYPED_TITLE), 'Cancel');
  await noDialog();
  api.stored = {...strategyRead(blocksStrategy(word('wheeze')), 2), updated_by_name: 'Ana'};
  await saveNow();
  await screen.findByText(/^Ana changed the strategy/);
  await saveNow();
  await choose(await dialog(TYPED_TITLE));
  await screen.findByText(SAVED);

  expect(protocol.stored('review_title')).toBe('Stored title');
  await noDialog();
  await userEvent.click(await headerSave());
  expect(within(await screen.findByRole('dialog')).getByRole('textbox', {name: /^What changed/})).toHaveValue('My note');
  await userEvent.keyboard('{Escape}');
  await noDialog();
  await press('Document view');
  expect(await screen.findByLabelText('Title')).toHaveValue('A new title');
});
