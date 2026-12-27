/** Search is the third view of the protocol page: what it keeps, asks and sends beside the document and the board. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {SUGGEST_POLL_MS} from '@/hooks/search/useSuggestions';
import {fieldId, type ProtocolRead} from '@/lib/protocol/fields';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  DOCUMENT_PATH,
  lostAnswer,
  renderSearch,
  RUN_URL,
  searchStarted,
  servePubmed,
  serveSearches,
  serveStrategy,
  serveSuggestions,
  STRATEGY_PATH,
  strategyRead,
  suggestionRun,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const START_BOX = {name: 'What do you want to find out?'};
const empty = (stored: ProtocolRead): ProtocolRead => ({...stored, is_empty: true, version: null});

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const title = () => screen.findByLabelText('Title');
const editTitle = async (text = 'A new title') => fireEvent.change(await title(), {target: {value: text}});
const findTerm = () => screen.findByRole('textbox', {name: 'Add a term'});
const back = () => act(async () => window.history.back());
const forward = () => act(async () => window.history.forward());
const address = () => window.location.pathname + window.location.search;
const noQuestion = () => {
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
};
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

interface SetUp extends NonNullable<Parameters<typeof renderSearch>[1]> {
  path?: string;
  strategy?: ReturnType<typeof strategyRead> | null;
  concepts?: NonNullable<Parameters<typeof serveStrategy>[1]>['concepts'];
}

function open({path = STRATEGY_PATH, strategy = strategyRead(blocksStrategy(word('asthma'))), concepts, ...page}: SetUp = {}) {
  serveSearches(() => []);
  const pubmed = servePubmed();
  const api = serveStrategy(strategy, {concepts});
  const protocol = page.protocol ?? createProtocolServer({review_title: 'Stored title'});
  renderSearch(path, {...page, protocol});
  return {api, pubmed, protocol};
}

/** A term added to the strategy, which waits for its save. */
const addTerm = async (text: string) => userEvent.type(await findTerm(), `${text}{Enter}`);

describe('the Search view: how it is reached', () => {
  it('the old link opens the Search view, replacing itself', async () => {
    open({path: '/projects/p1?tab=search&searchTab=strategy&searchPanel=log'});
    await findTerm();
    expect(address()).toBe(STRATEGY_PATH);
    await back();
    await waitFor(() => expect(address()).toBe('/dashboard'));
  });

  it('Back onto an old address opens Search with the saved protocol: unsaved edits of the page are lost', async () => {
    open({path: DOCUMENT_PATH});
    await editTitle();
    // An entry that the previous app left in this tab.
    window.history.pushState(null, '', '/projects/p1?tab=search&searchTab=strategy');
    window.history.pushState(null, '', DOCUMENT_PATH);
    await back();
    await findTerm();
    expect(address()).toBe(STRATEGY_PATH);
    await press('Document view');
    expect(await title()).toHaveValue('Stored title');
  });

  it('an empty protocol opens Search, not the start box, and the header behaves as on a started one', async () => {
    open({read: empty, strategy: null});
    expect(await screen.findByRole('heading', {name: 'Start a search strategy'})).toBeVisible();
    expect(screen.queryByRole('heading', START_BOX)).toBeNull();
    expect(screen.getByRole('button', {name: 'Export'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /^Versions/})).toBeInTheDocument();
  });

  it('Search and back leaves the start box', async () => {
    open({path: DOCUMENT_PATH, read: empty, strategy: null});
    await screen.findByRole('heading', START_BOX);
    expect(screen.queryByRole('button', {name: 'Export'})).toBeNull();
    await press('Strategy view');
    await screen.findByRole('heading', {name: 'Start a search strategy'});
    await back();
    expect(await screen.findByRole('heading', START_BOX)).toBeVisible();
    expect(screen.queryByRole('button', {name: 'Export'})).toBeNull();
  });

  it.each([
    ['a started protocol', undefined],
    ['an empty protocol', empty],
  ])('Write the strategy in the protocol opens the document at the field, from %s', async (_, read) => {
    open({read, strategy: null});
    await press('Write the strategy in the protocol');
    await waitFor(() => expect(document.getElementById(fieldId('search_strategy'))).toHaveFocus());
    expect(address()).toBe(DOCUMENT_PATH);
    // Taken once, and the review question did not take the focus after it.
    await waitFor(() => expect(window.history.state?.usr ?? null).toBeNull());
    await wait(50);
    expect(document.getElementById(fieldId('search_strategy'))).toHaveFocus();
  });
});

describe('the Search view beside the document: what is kept, asked and sent', () => {
  it('a term half typed and a title edit are there after Search, document, board and back', async () => {
    open({path: DOCUMENT_PATH});
    await editTitle();
    await press('Strategy view');
    await userEvent.type(await findTerm(), 'half a te');
    for (const view of ['Document view', 'Board view', 'Strategy view']) {
      await press(view);
      noQuestion();
      expect(screen.getByRole('button', {name: 'Save'})).toBeInTheDocument();
    }
    expect(await findTerm()).toHaveValue('half a te');
    await press('Document view');
    expect(await title()).toHaveValue('A new title');
  });

  it('with both unsaved it asks once, and leaving drops the failed strategy', async () => {
    const {api, protocol} = open({path: DOCUMENT_PATH});
    await editTitle();
    await press('Strategy view');
    api.next = {response: lostAnswer};
    await addTerm('sepsis');
    await screen.findByText('Not saved', {}, {timeout: 3000});
    await press('Go to PRISMA');
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
    await press('Leave without saving');
    await waitFor(() => expect(address()).toBe('/projects/p1?tab=prisma'));
    noQuestion();
    await wait(1000);
    expect(api.puts).toHaveLength(1);
    expect(protocol.saves()).toHaveLength(0);
    await press('Strategy view');
    await findTerm();
    expect(screen.queryByText('sepsis')).toBeNull();
  });

  it('Leave without saving over protocol edits still sends a waiting strategy', async () => {
    const {api, protocol} = open({path: DOCUMENT_PATH});
    await editTitle();
    await press('Strategy view');
    await addTerm('sepsis');
    await press('Go to PRISMA');
    await press('Leave without saving');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 500});
    await wait(1000);
    expect(api.puts).toHaveLength(1);
    expect(JSON.stringify(api.stored?.document)).toContain('sepsis');
    expect(protocol.stored('review_title')).toBe('Stored title');
  });

  it('going to the document sends a waiting strategy at once', async () => {
    const {api} = open();
    await addTerm('sepsis');
    await press('Document view');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 500});
    expect(await title()).toBeVisible();
  });

  it('a waiting strategy alone asks nothing on the way out', async () => {
    const {api} = open();
    await addTerm('sepsis');
    await press('Go to PRISMA');
    noQuestion();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 500});
  });

  it('a run stays in the view and keeps a title edit; Go to Sources asks about the edit', async () => {
    open({path: DOCUMENT_PATH});
    server.use(http.post(RUN_URL, () => HttpResponse.json({ok: true, data: searchStarted()}, {status: 202})));
    await editTitle();
    await press('Strategy view');
    const run = await screen.findByRole('button', {name: /^Run and import/});
    await waitFor(() => expect(run).toBeEnabled());
    await userEvent.click(run);
    const line = (await screen.findByText('Search saved')).closest<HTMLElement>('[role="status"]');
    expect(line).toBeVisible();
    expect(address()).toBe(STRATEGY_PATH);
    noQuestion();
    await press('Go to Sources');
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Keep editing'}));
    expect(address()).toBe(STRATEGY_PATH);
    await press('Document view');
    expect(await title()).toHaveValue('A new title');
    await press('Strategy view');
    await press('Go to Sources');
    await press('Leave without saving');
    await waitFor(() => expect(address()).toBe('/projects/p1?tab=articles&articlesTab=sources'));
  });
});

describe('the Search view, hidden', () => {
  it('hidden, the Search view opens no dialog and asks for no suggestion', async () => {
    const {api} = open();
    const suggestions = serveSuggestions({runs: [suggestionRun({status: 'running', candidates: []})]});
    await waitFor(() => expect(suggestions.reads).toBeGreaterThan(0));
    api.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    await addTerm('sepsis');
    await press('Document view');
    await title();
    await waitFor(() => expect(api.puts).toHaveLength(1));
    const {reads} = suggestions;
    await wait(SUGGEST_POLL_MS + 500);
    noQuestion();
    expect(suggestions.reads).toBe(reads);
    await press('Strategy view');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  async function openLimit() {
    await press('Add a limit');
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Publication type'}));
    const dialog = within(await screen.findByRole('dialog', {name: 'Publication type'}));
    await userEvent.click(dialog.getByRole('checkbox', {name: 'Review'}));
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Only');
  }
  async function openStartOver() {
    await press('Start over');
    await screen.findByRole('alertdialog', {name: 'Start over?'});
  }
  /** From the document to Search, where a dialog is opened, and the browser's Back. */
  async function backOver(openDialog: () => Promise<void>) {
    const served = open({path: DOCUMENT_PATH});
    await title();
    await press('Strategy view');
    await findTerm();
    await openDialog();
    await back();
    expect(await title()).toBeVisible();
    await waitFor(noQuestion);
    return served;
  }

  it.each([
    ['the limit dialog', openLimit],
    ['the Start over dialog', openStartOver],
  ])('Back over %s shows the document alone', async (_, openDialog) => {
    await backOver(openDialog);
    expect(address()).toBe(DOCUMENT_PATH);
  });

  it('coming back finds the limit as it was written, and leaving from the document asks about it', async () => {
    await backOver(openLimit);
    await forward();
    const dialog = within(await screen.findByRole('dialog', {name: 'Publication type'}));
    expect(dialog.getByRole('checkbox', {name: 'Review'})).toBeChecked();
    expect(dialog.getByRole('textbox', {name: 'Reason'})).toHaveValue('Only');
    await back();
    await waitFor(noQuestion);
    await press('Go to another project');
    expect(await screen.findByRole('alertdialog', {name: 'Leave without saving?'})).toBeInTheDocument();
  });

  it('coming back finds Start over still asking, and nothing was started over', async () => {
    const {api} = await backOver(openStartOver);
    await forward();
    const dialog = await screen.findByRole('alertdialog', {name: 'Start over?'});
    await userEvent.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Start over'})).toHaveFocus());
    expect(screen.getByText('asthma', {selector: 'li > span'})).toBeInTheDocument();
    expect(api.puts).toHaveLength(0);
  });
});

describe('the Search view: its start screen and its pane', () => {
  const QUESTION = 'protocol_metadata.review_question';
  const SAVE_FIRST = 'To build the search from your question and its elements, save the protocol first.';
  const POPULATION: SetUp['concepts'] = [{element: 'population', name: 'Population', description: '', suggested: true}];
  it.each([
    ['saved elements', {[QUESTION]: 'Do statins help?'}, POPULATION, null, 'Build from your question', false],
    ['saved elements and an unsaved question', {}, POPULATION, 'Do statins help?', 'Build from your question', false],
    ['a saved question without elements', {[QUESTION]: 'Do statins help?'}, [], null, 'Build a search', false],
    ['only an unsaved question', {}, [], 'Do statins help?', 'Build a search', true],
    ['no question', {}, [], null, 'Build a search', false],
    ['a question emptied and not saved', {[QUESTION]: 'Do statins help?'}, [], '  ', 'Build a search', false],
  ])('the start screen offers Build from your question only for the concepts the server read: %s', async (_, values, concepts, typed, name, saveFirst) => {
    open({path: DOCUMENT_PATH, strategy: null, concepts, protocol: createProtocolServer(values)});
    if (typed !== null) fireEvent.change(await screen.findByLabelText('Review question'), {target: {value: typed}});
    await press('Strategy view');
    expect(await screen.findByRole('button', {name: /^Build/})).toHaveAccessibleName(name);
    expect(screen.queryAllByText(SAVE_FIRST)).toHaveLength(saveFirst ? 1 : 0);
    // Logging a search stays in Sources.
    expect(screen.queryByRole('button', {name: 'Log a search I already ran'})).toBeNull();
  });

  it.each([
    ['a reviewer has no', false],
    ['a manager has', true],
  ])('%s Write the strategy in the protocol', async (_, can_edit) => {
    open({strategy: null, read: (stored) => ({...stored, can_edit})});
    await screen.findByRole('button', {name: 'Build a search'});
    expect(screen.queryAllByRole('button', {name: 'Write the strategy in the protocol'})).toHaveLength(can_edit ? 1 : 0);
  });

  it('the results pane is measured from the view', async () => {
    open();
    const pane = await screen.findByRole('complementary');
    expect(pane).toHaveClass('@[56rem]/strategy:max-h-[calc(100cqh-1rem)]');
    expect(pane.className).not.toContain('100dvh');
    expect(pane.closest('.\\[container-type\\:size\\]')).toHaveClass('overflow-y-auto');
  });
});
