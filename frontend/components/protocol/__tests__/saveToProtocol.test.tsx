/** Save to protocol: the button under the state line, what it sends, why it is off and what is said after it. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn()}}));

import {fieldId, type ProtocolRead} from '@/lib/protocol/fields';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import type {ProtocolQueryRead} from '@/services/strategyService';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {aDraft, serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  clickTwice,
  lostAnswer,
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
import {server} from '@/test/mocks/server';

const DATABASES = 'protocol_metadata.databases';
const FROM = 'protocol_metadata.search_date_from';
const SAVE = {name: 'Save to protocol'};
const SAVED = 'Saved to the protocol.';
const FAILED = 'Could not save to the protocol. Try again.';
const NOTHING = 'Nothing to save.';
const CLASH_NOTICE = 'Someone else changed these fields while you were editing:';
const CLASH = {name: 'The protocol has other values'};
const LATER = {timeout: 3000};

const since = (from_date: string): StrategyDocument => {
  const document = blocksStrategy(word('asthma')) as BlocksStrategy;
  return {...document, limits: {...document.limits, dates: {from_date, to_date: null, reason: 'New drug'}}} as StrategyDocument;
};
/** The protocol holds this strategy, frozen when it was saved. */
const savedQuery = (document: StrategyDocument, over: Partial<ProtocolQueryRead> = {}) => {
  const {query_text, protocol_fields} = strategyRead(document);
  return protocolQueryRead({
    origin: 'saved',
    protocol_text: query_text,
    query_text,
    document,
    strategy_version: 1,
    written: protocol_fields,
    saved_at: '2026-12-20T12:00:00Z',
    ...over,
  });
};

type Fake = ReturnType<typeof createProtocolServer>;
interface SetUp {
  document?: StrategyDocument;
  query?: ProtocolQueryRead;
  values?: NonNullable<Parameters<typeof createProtocolServer>[0]>;
  read?: (stored: ProtocolRead) => ProtocolRead;
  before?: (protocol: Fake) => void;
}
function open({document = blocksStrategy(word('asthma')), query = protocolQueryRead(), values = {}, read, before}: SetUp = {}) {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategyRead(document));
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: query.protocol_text, ...values});
  protocol.query.read = query;
  protocol.search.strategy = () => api.stored;
  before?.(protocol);
  renderSearch(STRATEGY_PATH, {protocol, read});
  return {api, protocol, posts: protocol.search.posts};
}

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const save = () => screen.findByRole('button', SAVE);
/** Ready: nothing holds it. */
const ready = async () => {
  await waitFor(() => expect(screen.getByRole('button', SAVE)).not.toHaveAttribute('aria-disabled', 'true'), LATER);
  return save();
};
const saveNow = async () => userEvent.click(await ready());
const offFor = async (reason: string) => {
  const button = await save();
  await waitFor(() => expect(button).toHaveAccessibleDescription(reason), LATER);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toBeEnabled();
  // Peer review says some of the same reasons beside its own buttons.
  expect(within(screen.getByRole('complementary')).getByText(reason)).toBeVisible();
};
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const headerSave = () => within(screen.getByRole('banner')).findByRole('button', {name: 'Save'});
/** The page's own save, as far as the answer. */
const saveThePage = async () => {
  await userEvent.click(await headerSave());
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
};
const inPanel = async (act_: (dialog: ReturnType<typeof within>) => Promise<unknown>) => {
  await press('Edit where and when to search');
  const dialog = within(await screen.findByRole('dialog', {name: 'Where and when to search'}));
  await act_(dialog);
  await userEvent.click(dialog.getByRole('button', {name: 'Done'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};
const addDatabase = (name: string) => inPanel((dialog) => userEvent.type(dialog.getByLabelText('Databases'), `${name}{Enter}`));
const editTitle = async (value = 'A new title') => {
  await press('Document view');
  fireEvent.change(await screen.findByLabelText('Title'), {target: {value}});
  await press('Strategy view');
};
const gate = () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  return {hold, release};
};

beforeEach(() => vi.clearAllMocks());
// Before the unmount, which would send what a test left unsaved into the next one.
afterEach(() => clearAllStrategyDrafts());

describe('what is sent', () => {
  it('saves at once and says so', async () => {
    const {protocol, posts} = open();
    await saveNow();
    expect(await screen.findByText(SAVED)).toHaveAttribute('role', 'status');
    expect(posts).toEqual([{base_version: 3, fields: {}, note: null, keep: [], strategy_version: 1, placement: null}]);
    expect(protocol.stored('search_strategy')).toBe('("asthma"[tiab])');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('sends only edits of searches, keeps the title edit and the note', async () => {
    const {protocol, posts} = open();
    await editTitle();
    await userEvent.click(await headerSave());
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.type(dialog.getByRole('textbox', {name: /^What changed/}), 'My note');
    await userEvent.click(dialog.getByRole('button', {name: 'Cancel'}));
    await addDatabase('Embase');
    await saveNow();
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({fields: {protocol_metadata: {databases: ['Embase']}}, note: null});
    expect(posts[0].fields).toEqual({protocol_metadata: {databases: ['Embase']}});
    expect(protocol.stored(DATABASES)).toEqual(['Embase']);
    expect(protocol.stored('review_title')).toBe('Stored title');
    await userEvent.click(await headerSave());
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', {name: /^What changed/})).toHaveValue('My note');
    await userEvent.keyboard('{Escape}');
    await press('Document view');
    expect(await screen.findByLabelText('Title')).toHaveValue('A new title');
    expect(screen.queryByText(CLASH_NOTICE)).toBeNull();
  });

  it('two presses send one request', async () => {
    const {hold, release} = gate();
    const {posts} = open({before: ({search}) => void (search.hold = hold)});
    await clickTwice(await ready());
    const running = await screen.findByRole('button', {name: 'Saving to the protocol'});
    expect(running).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(running);
    release();
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(1);
  });

  it('the same query with a stale date in the protocol can be saved', async () => {
    const document = since('2010-01-01');
    const {protocol} = open({
      document,
      query: savedQuery(document, {written: {search_date_from: '2009-01-01', search_date_to: null, language_restrictions: null}}),
      values: {[FROM]: '2009-01-01'},
    });
    await saveNow();
    await screen.findByText(SAVED);
    expect(protocol.stored(FROM)).toBe('2010-01-01');
    await offFor(NOTHING);
  });

  it('a save that only freezes the row is read again and says Nothing to save.', async () => {
    const document = blocksStrategy(word('asthma'));
    const {protocol, posts} = open({document, query: savedQuery(document, {saved_at: null})});
    const before = protocol.read().base_version;
    await saveNow();
    await screen.findByText(SAVED);
    await offFor(NOTHING);
    expect(posts).toHaveLength(1);
    expect(protocol.read().base_version).toBe(before);
  });
});

describe('a value kept over a newer one', () => {
  /** Databases read as A; a colleague stores Y; Keep mine, whose resend fails; back to A. */
  async function keptAndUndone(document?: StrategyDocument) {
    const view = open({document, values: {[DATABASES]: ['A']}});
    await ready();
    await addDatabase('B');
    view.protocol.externalWrite({[DATABASES]: ['Y']});
    await saveThePage();
    await screen.findByText(CLASH_NOTICE);
    view.protocol.failSaves('network');
    await press('Keep mine');
    await waitFor(() => expect(screen.queryByText(CLASH_NOTICE)).toBeNull());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    vi.mocked(toast.error).mockClear();
    await inPanel(async (dialog) => {
      const chip = dialog.getByText('B').closest('li') as HTMLElement;
      await userEvent.click(within(chip).getByRole('button'));
    });
    return view;
  }

  it('a kept value set back to the first text is stored, never dropped', async () => {
    const {protocol, posts} = await keptAndUndone();
    await saveNow();
    await screen.findByText(SAVED);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({base_version: 4, keep: [], fields: {protocol_metadata: {databases: ['A']}}});
    expect(protocol.stored(DATABASES)).toEqual(['A']);
  });

  it('a clash found by that step is the answer of this save, and the page shows no notice', async () => {
    const {protocol, posts} = await keptAndUndone();
    protocol.externalWrite({[DATABASES]: ['Z']});
    await saveNow();
    expect(await screen.findByRole('dialog', CLASH)).toBeVisible();
    expect(posts).toHaveLength(0);
    expect(screen.queryByText(CLASH_NOTICE)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Keep mine'})).toBeNull();
    expect(protocol.stored(DATABASES)).toEqual(['Z']);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['a strategy text', 'search_strategy', 'typed by a colleague'],
    ['a date the strategy fills', FROM, '1999-01-01'],
  ] as const)('%s that moved between the two reads is a clash of that answer too', async (_, key, theirs) => {
    const {protocol, posts} = await keptAndUndone(since('2010-01-01'));
    protocol.externalWrite({[key]: theirs});
    await saveNow();
    expect(await screen.findByRole('dialog', CLASH)).toBeVisible();
    expect(posts).toHaveLength(0);
    expect(protocol.stored(key)).toBe(theirs);
  });
});

describe('what the page keeps', () => {
  it("text typed in the document's strategy field while the save runs stays an edit, without a clash", async () => {
    const {hold, release} = gate();
    const {protocol} = open({before: ({search}) => void (search.hold = hold)});
    await saveNow();
    await waitFor(() => expect(protocol.search.posts).toHaveLength(1));
    await press('Document view');
    const field = () => document.getElementById(fieldId('search_strategy')) as HTMLTextAreaElement;
    await waitFor(() => expect(field()).toBeInTheDocument());
    fireEvent.change(field(), {target: {value: 'typed meanwhile'}});
    release();
    await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(1));
    await wait(50);
    expect(field()).toHaveValue('typed meanwhile');
    expect(screen.queryByText(CLASH_NOTICE)).toBeNull();
    expect(await headerSave()).toBeEnabled();
  });

  it("a clash leaves the page's ledger empty", async () => {
    const {protocol, posts} = open({values: {[DATABASES]: ['A']}});
    await ready();
    await addDatabase('B');
    protocol.externalWrite({[DATABASES]: ['Y']});
    await saveNow();
    await screen.findByRole('dialog', CLASH);
    await press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts).toHaveLength(1);
    expect(protocol.stored(DATABASES)).toEqual(['Y']);
    expect(screen.queryByText(CLASH_NOTICE)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Keep mine'})).toBeNull();
    expect(await headerSave()).toBeEnabled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('why it is off', () => {
  const STOPPED: [string, SetUp, (view: ReturnType<typeof open>) => Promise<unknown>][] = [
    ['Could not compare with the protocol', {before: ({query}) => void (query.fail = () => refusal(404, 'NOT_FOUND'))}, async () => {}],
    ['Reading what the protocol has.', {before: ({query}) => void (query.hold = new Promise(() => {}))}, async () => {}],
    [
      'Wait until the strategy is saved.',
      {document: textStrategy('asthma')},
      async ({api}) => {
        await ready();
        api.next = {response: lostAnswer};
        await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' x');
      },
    ],
    [
      'Choose a version of the strategy first.',
      {document: textStrategy('asthma')},
      async ({api}) => {
        await ready();
        api.stored = strategyRead(textStrategy('theirs'), 2);
        await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' x');
        await screen.findByRole('dialog', {}, LATER);
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      },
    ],
    ['Add a term first.', {document: blocksStrategy()}, async () => {}],
    [
      'Wait for the protocol to be saved.',
      {},
      async () => {
        await ready();
        await editTitle();
        server.use(http.patch('*/api/v1/projects/p1/protocol', () => new Promise<Response>(() => {})));
        await userEvent.click(await headerSave());
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      },
    ],
    [
      'Choose between the versions of the protocol first.',
      {},
      async ({protocol}) => {
        await ready();
        await editTitle();
        protocol.externalWrite({review_title: 'Theirs'});
        await saveThePage();
        await screen.findByText(CLASH_NOTICE);
      },
    ],
    ['Save or discard your edits first.', {}, async () => typeInStrategyField()],
    [NOTHING, {query: savedQuery(blocksStrategy(word('asthma')))}, async () => {}],
  ];
  const typeInStrategyField = async () => {
    await ready();
    await press('Document view');
    await waitFor(() => expect(document.getElementById(fieldId('search_strategy'))).toBeInTheDocument());
    fireEvent.change(document.getElementById(fieldId('search_strategy')) as HTMLElement, {target: {value: 'mine'}});
    await press('Strategy view');
  };

  it.each(STOPPED)('each reason is said and linked to the button: %s', async (reason, setUp, make) => {
    const view = open(setUp);
    await make(view);
    await offFor(reason);
    await userEvent.click(await save());
    await wait(50);
    expect(view.posts).toHaveLength(0);
  });

  it('each reason is said and linked to the button: an AI draft', async () => {
    serveSearches(() => []);
    servePubmed();
    serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
    const protocol = createProtocolServer({review_title: 'Stored title'});
    renderSearch(STRATEGY_PATH, {protocol});
    // After the page's own handlers, which say that nothing was drafted.
    serveDraft({draft: aDraft()});
    await offFor('Wait for the AI draft to end.');
  });

  it('after a save the button keeps the focus and says Nothing to save.', async () => {
    open();
    await saveNow();
    await offFor(NOTHING);
    expect(await save()).toHaveFocus();
  });

  it('Go to field from an unsaved strategy text opens the document there', async () => {
    open();
    await typeInStrategyField();
    await offFor('Save or discard your edits first.');
    await press('Go to field');
    await waitFor(() => expect(document.getElementById(fieldId('search_strategy'))).toHaveFocus());
    expect(window.location.search).toBe('?tab=protocol');
  });
});

describe('a save that fails', () => {
  const refuseDatabases = () => {
    const errors = [{type: 'value_error', loc: ['body', 'fields', 'protocol_metadata', 'databases', 0], msg: 'Not a database'}];
    return HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {errors}}}, {status: 422});
  };

  it('a refused database opens its field', async () => {
    const {protocol} = open({before: ({search}) => void (search.fail = refuseDatabases)});
    await addDatabase('Embase');
    await saveNow();
    await waitFor(() => expect(document.getElementById(fieldId(DATABASES))).toHaveFocus());
    expect(window.location.search).toBe('?tab=protocol');
    expect(screen.getAllByText('Not a database').some((one) => !one.closest('[hidden]'))).toBe(true);
    expect(protocol.stored(DATABASES)).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['by the rule of the page', 'x'.repeat(121), 'Each item holds at most 120 characters', null, 0],
    ['by the server', 'Embase', 'Not a database', refuseDatabases, 1],
  ])('a refused database is gone to past an error elsewhere on the page: %s', async (_, name, message, fail, sent) => {
    const {posts} = open({before: ({search}) => void (search.fail = fail)});
    await press('Document view');
    const question = await screen.findByLabelText('Review question');
    fireEvent.change(question, {target: {value: 'x'.repeat(4001)}});
    fireEvent.blur(question);
    await waitFor(() => expect(question).toHaveAccessibleDescription('At most 4000 characters'));
    await press('Strategy view');
    await addDatabase(name);
    await saveNow();
    await waitFor(() => expect(document.getElementById(fieldId(DATABASES))).toHaveFocus());
    expect(screen.getAllByText(message).some((one) => !one.closest('[hidden]'))).toBe(true);
    expect(posts).toHaveLength(sent);
  });

  it('a 422 that names no field is said as a failure', async () => {
    open({
      before: ({search}) =>
        void (search.fail = () =>
          HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {field: 'fields'}}}, {status: 422})),
    });
    await saveNow();
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED);
    expect(window.location.search).toContain('protocolTab=search');
  });

  it.each([
    ['a 500', lostAnswer],
    ['an answer that cannot be read', () => HttpResponse.json({ok: true, data: null})],
  ])('a failure is said, without a toast, and the next press works: %s', async (_, fail) => {
    const {protocol, posts} = open({before: ({search}) => void (search.fail = fail)});
    await saveNow();
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED);
    expect(toast.error).not.toHaveBeenCalled();
    protocol.search.fail = null;
    await saveNow();
    await screen.findByText(SAVED);
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(posts).toHaveLength(2);
  });
});

describe('beside the other buttons', () => {
  it("the header's Save is outline while Save to protocol shows, and filled in the document", async () => {
    open();
    await editTitle();
    await save();
    expect(await headerSave()).toHaveClass('border-input');
    expect(await save()).toHaveClass('bg-primary');
    expect(await screen.findByRole('button', {name: /^Run and import/})).toHaveClass('border-input');
    await press('Document view');
    await waitFor(async () => expect(await headerSave()).toHaveClass('bg-primary'));
  });

  it('a reviewer reads who saves; the run is then the filled button', async () => {
    open({read: (stored) => ({...stored, can_edit: false})});
    expect(await screen.findByText('A manager saves this to the protocol.')).toBeVisible();
    expect(screen.queryByRole('button', SAVE)).toBeNull();
    expect(await screen.findByRole('button', {name: /^Run and import/})).toHaveClass('bg-primary');
  });
});

describe('after a save', () => {
  it('the line goes with the next edit of the strategy', async () => {
    open({document: textStrategy('asthma')});
    await saveNow();
    await screen.findByText(SAVED);
    await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' x');
    expect(screen.queryByText(SAVED)).toBeNull();
  });

  it('a final protocol offers Record amendment, which opens the dialog', async () => {
    open({before: (fake) => fake.externalMark('final')});
    await saveNow();
    await screen.findByText('This change is not yet an amendment.');
    const pane = within(screen.getByRole('complementary'));
    await userEvent.click(pane.getByRole('button', {name: 'Record amendment'}));
    expect(await screen.findByRole('dialog', {name: 'Record an amendment'})).toBeVisible();
    // Closed, it does not come back by itself.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Back to what opened it: the link of the pane, or the button of the header.
    const link = pane.getByRole('button', {name: 'Record amendment'});
    const button = () => within(screen.getByRole('banner')).getByRole('button', {name: 'Record amendment'});
    await waitFor(() => expect(link).toHaveFocus());
    await userEvent.click(button());
    await screen.findByRole('dialog', {name: 'Record an amendment'});
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button()).toHaveFocus());
  });

  it('without a final mark nothing is said of an amendment', async () => {
    open();
    await saveNow();
    await screen.findByText(SAVED);
    expect(screen.queryByText('This change is not yet an amendment.')).toBeNull();
  });

  it('Go to Sources asks about a title edit', async () => {
    open();
    await editTitle();
    await saveNow();
    await screen.findByText(SAVED);
    await press('Go to Sources');
    expect(await screen.findByRole('alertdialog', {name: 'Leave without saving?'})).toBeVisible();
    await press('Leave without saving');
    await waitFor(() => expect(window.location.search).toBe('?tab=articles&articlesTab=sources'));
  });
});
