/** What the person is told, and asked, about strategy work that is not saved. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {
  blocksStrategy,
  lostAnswer,
  renderSearch,
  RUN_URL,
  searchRow,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  STRATEGY_URL,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {server} from '@/test/mocks/server';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import type {SearchRow} from '@/services/searchService';

const LATER = {timeout: 3000};
const TOO_LONG = 'The query is longer than 50,000 characters.';
const NEWER_PRUMO = 'This strategy was saved by a newer version of prumo. Reload the page in a few minutes.';

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const field = (name: string) => screen.getByRole('textbox', {name});
const findField = (name: string) => screen.findByRole('textbox', {name});
const addWord = async (text: string) => userEvent.type(await findField('Add a word or a phrase'), `${text}{Enter}`);
const refuse = (status: number, code: string, message: string) => () =>
  HttpResponse.json({ok: false, error: {code, message}}, {status});

function start(document: StrategyDocument = blocksStrategy(word('asthma'))) {
  const rows: SearchRow[] = [];
  serveSearches(() => rows);
  const api = serveStrategy(strategyRead(document));
  const pubmed = servePubmed();
  renderSearch(STRATEGY_PATH);
  return {api, pubmed, rows};
}

afterEach(() => {
  // Before the unmount, which would send what a test left unsaved into the next one.
  clearAllStrategyDrafts();
  vi.restoreAllMocks();
});

describe('the reason of a save that failed', () => {
  it.each([
    ['422', refuse(422, 'VALIDATION_ERROR', TOO_LONG), TOO_LONG],
    ['403', refuse(403, 'FORBIDDEN', 'Reviewer role required'), 'Reviewer role required'],
    ['429', refuse(429, 'RATE_LIMIT_EXCEEDED', 'slow'), 'Too many requests. Try again in a minute.'],
    ['503', refuse(503, 'SERVICE_UNAVAILABLE', NEWER_PRUMO), NEWER_PRUMO],
    ['500', lostAnswer, 'No answer came back.'],
  ])('%s is said beside "Not saved", until the next edit', async (_, response, reason) => {
    const {api} = start();
    api.next = {response};
    await addWord('sepsis');
    expect(await screen.findByText(reason, {}, LATER)).toBeInTheDocument();
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    await addWord('fever');
    expect(screen.queryByText(reason)).toBeNull();
    expect(await screen.findByText('Saved', {}, LATER)).toBeInTheDocument();
  });

  it('goes with a successful retry, whose press keeps the focus in the view', async () => {
    const {api} = start();
    api.next = {response: refuse(422, 'VALIDATION_ERROR', TOO_LONG)};
    await addWord('sepsis');
    await screen.findByText(TOO_LONG, {}, LATER);
    screen.getByRole('button', {name: 'Try again'}).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).not.toBe(document.body);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(screen.queryByText(TOO_LONG)).toBeNull();
  });

  it('a first read refused by a newer prumo says so', async () => {
    serveSearches(() => []);
    server.use(http.get(STRATEGY_URL, refuse(503, 'SERVICE_UNAVAILABLE', NEWER_PRUMO)));
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByText(NEWER_PRUMO)).toBeInTheDocument();
    expect(screen.queryByText('Check your connection and try again.')).toBeNull();
  });
});

describe('a save that ends while Sources is shown', () => {
  it.each([
    ['a conflict', null, 'This strategy was changed elsewhere.'],
    ['a 500', lostAnswer, 'No answer came back.'],
    ['a 422', refuse(422, 'VALIDATION_ERROR', TOO_LONG), TOO_LONG],
  ])('%s is said there, until the strategy is shown', async (_, response, description) => {
    const said = vi.spyOn(toast, 'error');
    const dismissed = vi.spyOn(toast, 'dismiss');
    const {api} = start(textStrategy());
    await userEvent.type(await findField('PubMed query'), ' mine');
    if (response) api.next = {response};
    else api.stored = strategyRead(textStrategy('theirs'), 2);
    await press('Sources view');
    await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
    const options = said.mock.calls[0][1];
    expect(options).toMatchObject({description, action: {label: 'Open strategy'}});
    expect(screen.queryByRole('dialog')).toBeNull();
    dismissed.mockClear();
    const action = options?.action as unknown as {onClick: (event: object) => void};
    act(() => action.onClick({preventDefault: () => {}}));
    await waitFor(() => expect(dismissed).toHaveBeenCalledWith(options?.id));
    if (response) expect(screen.getByText(description)).toBeInTheDocument();
    else expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('is said too when a run moved the person to Sources', async () => {
    const said = vi.spyOn(toast, 'error');
    const {api, rows} = start(textStrategy());
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(RUN_URL, async () => {
        await held;
        rows.push(searchRow({id: 'ran', source: 'pubmed', query_origin: 'run_here'}));
        const data = {search_id: 'ran', sync_run_id: 'r1', count: 812, import_status: 'pending'};
        return HttpResponse.json({ok: true, data}, {status: 202});
      }),
    );
    await userEvent.click(await screen.findByRole('button', {name: /^Run and import/}));
    await userEvent.type(field('PubMed query'), ' mine');
    api.next = {response: lostAnswer};
    answer();
    await waitFor(() => expect(window.location.search).toContain('searchTab=sources'));
    await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
  });

  it('says nothing while the strategy is on screen', async () => {
    const said = vi.spyOn(toast, 'error');
    const {api} = start();
    await press('Sources view');
    await press('Strategy view');
    api.next = {response: lostAnswer};
    await addWord('sepsis');
    await screen.findByText('Not saved', {}, LATER);
    expect(said).not.toHaveBeenCalled();
  });
});

describe('work that is unfinished', () => {
  const writeNote = async () => {
    await press('Add a source');
    await userEvent.type(field('What you took from it'), 'The trial terms');
  };
  const keepEditing = async () => {
    await press('Go to PRISMA');
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
  };

  it('half a reused source asks before leaving, and stops neither the save nor the run', async () => {
    const {api} = start();
    await writeNote();
    await addWord('sepsis');
    await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: /^Run and import/})).toBeEnabled());
    await keepEditing();
    expect(field('What you took from it')).toHaveValue('The trial terms');
  });

  const typeInto = (name: string, text: string) => async () => userEvent.type(await findField(name), text);
  const empty = (name: string) => () => userEvent.clear(field(name));

  it.each([
    ['a term', typeInto('Add a word or a phrase', 'seps'), empty('Add a word or a phrase')],
    ['a MeSH search', typeInto('Find a MeSH heading', 'seps'), empty('Find a MeSH heading')],
    ['a known article', typeInto('Add a PMID or DOI', '3145'), empty('Add a PMID or DOI')],
    [
      'a limit',
      async () => {
        await press('Add a limit');
        await userEvent.click(await screen.findByRole('menuitem', {name: 'Publication type'}));
        await userEvent.type(await findField('Reason'), 'Trials only');
      },
      () => press('Cancel'),
    ],
  ])('%s half typed asks before leaving, and nothing asks once it is emptied', async (_, write, drop) => {
    start();
    await write();
    // Not `userEvent`: the dialog of a limit covers the page.
    const leave = () => fireEvent.click(screen.getByRole('button', {name: 'Go to PRISMA', hidden: true}));
    leave();
    const asked = await screen.findByRole('alertdialog');
    await userEvent.click(within(asked).getByRole('button', {name: 'Keep editing'}));
    await drop();
    leave();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.location.search).toContain('tab=prisma');
  });

  it('a half-typed term stops neither the save nor the run', async () => {
    const {api} = start();
    await userEvent.type(await findField('Add a word or a phrase'), 'seps');
    await userEvent.type(field('Concept name'), ' adults');
    await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: /^Run and import/})).toBeEnabled());
    await keepEditing();
    expect(field('Add a word or a phrase')).toHaveValue('seps');
  });

  it('once added, or emptied, nothing asks', async () => {
    const {api} = start();
    await writeNote();
    await userEvent.type(field('Reference'), 'Doe 2020');
    await userEvent.click(within(screen.getByRole('form')).getByRole('button', {name: 'Add'}));
    await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
    await writeNote();
    await userEvent.clear(field('What you took from it'));
    await press('Go to PRISMA');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.location.search).toContain('tab=prisma');
  });

  it('a concept name that is too long asks before leaving', async () => {
    start();
    await userEvent.click(await findField('Concept name'));
    await userEvent.paste('a'.repeat(201));
    await keepEditing();
    expect((field('Concept name') as HTMLInputElement).value.length).toBeGreaterThan(200);
  });

  it('half a source stays when the other version is taken', async () => {
    const {api} = start();
    await writeNote();
    api.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    await addWord('sepsis');
    const dialog = await screen.findByRole('dialog', {}, LATER);
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    expect(await screen.findByText('theirs', {selector: 'li > span'})).toBeInTheDocument();
    expect(field('What you took from it')).toHaveValue('The trial terms');
  });
});

describe('a conflict', () => {
  it('never says that it was somebody else, and names who saved', async () => {
    const {api} = start();
    await findField('Concept name');
    api.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    await addWord('sepsis');
    const dialog = await screen.findByRole('dialog', {name: 'This strategy was changed elsewhere'}, LATER);
    expect(dialog).toHaveTextContent('Bia saved it on Dec 20, 2026');
    expect(within(dialog).queryByText(/The two queries are the same/)).toBeNull();
    expect(document.body).not.toHaveTextContent(/someone else/i);
  });

  it('over two equal queries says where the difference is', async () => {
    const {api} = start();
    await findField('Concept name');
    const renamed = blocksStrategy(word('asthma')) as Extract<StrategyDocument, {mode: 'blocks'}>;
    renamed.concepts[0].name = 'Adults';
    api.stored = strategyRead(renamed, 2);
    await userEvent.type(await findField('Add a PMID or DOI'), '31452104{Enter}');
    const dialog = await screen.findByRole('dialog', {}, LATER);
    expect(within(dialog).getByText(/The two queries are the same/)).toBeInTheDocument();
  });

  it('shows a term added while the refused save was on its way', async () => {
    const {api} = start();
    await findField('Concept name');
    api.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    const answer = api.hold();
    await addWord('sepsis');
    await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
    await addWord('fever');
    answer();
    const dialog = await screen.findByRole('dialog', {}, LATER);
    const yours = within(dialog).getByRole<HTMLTextAreaElement>('textbox', {name: 'Your query'});
    expect(yours.value).toContain('sepsis');
    expect(yours.value).toContain('fever');
    expect(api.puts.map((put) => put.row_version)).toEqual([1, 1]);
    expect(api.stored).toMatchObject({row_version: 2});
  });
});
