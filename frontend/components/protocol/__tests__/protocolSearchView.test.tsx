/** Search is the third view of the protocol page: what it keeps, asks and sends beside the document and the board. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  servePubmed,
  serveSearches,
  serveStrategy,
  serveSuggestions,
  STRATEGY_PATH,
  strategyRead,
  suggestionRun,
  word,
} from '@/test/helpers/searchHarness';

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
  canReview?: boolean;
}

function open({path = STRATEGY_PATH, strategy = strategyRead(blocksStrategy(word('asthma'))), concepts, canReview, ...page}: SetUp = {}) {
  serveSearches(() => []);
  const pubmed = servePubmed();
  const api = serveStrategy(strategy, {concepts, canReview});
  const protocol = page.protocol ?? createProtocolServer({review_title: 'Stored title'});
  renderSearch(path, {...page, protocol});
  return {api, pubmed, protocol};
}

/** A term added to the strategy, which waits for its save. */
const addTerm = async (text: string) => userEvent.type(await findTerm(), `${text}{Enter}`);

describe('the Search view: what a person who cannot edit the protocol is told', () => {
  const reader = (stored: ProtocolRead): ProtocolRead => ({...stored, can_edit: false});
  const REVIEWER = 'You can edit the strategy. Only project managers can edit the protocol.';
  const VIEWER = 'You can read the strategy. Only reviewers and managers can change it.';
  const DOCUMENT = /^Only project managers can edit the protocol/;

  it.each([
    ['a reviewer: that the strategy is theirs to edit', true, REVIEWER, VIEWER],
    ['a viewer: that they can read, once', false, VIEWER, REVIEWER],
  ])('%s', async (_, canReview, said, notSaid) => {
    open({read: reader, canReview});
    expect(await screen.findByText(said)).toBeVisible();
    expect(screen.queryByText(notSaid)).toBeNull();
    expect(screen.queryByText(DOCUMENT)).toBeNull();
    await press('Document view');
    expect(await screen.findByText(DOCUMENT)).toBeVisible();
    expect(screen.queryByText(REVIEWER)).toBeNull();
  });
});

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
    expect(await screen.findByRole('heading', {name: 'Build your PubMed search'})).toBeVisible();
    expect(screen.queryByRole('heading', START_BOX)).toBeNull();
    expect(screen.getByRole('button', {name: 'Export'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /^Versions/})).toBeInTheDocument();
  });

  it('Search and back leaves the start box', async () => {
    open({path: DOCUMENT_PATH, read: empty, strategy: null});
    await screen.findByRole('heading', START_BOX);
    expect(screen.queryByRole('button', {name: 'Export'})).toBeNull();
    await press('Strategy view');
    await screen.findByRole('heading', {name: 'Build your PubMed search'});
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
  const POPULATION: SetUp['concepts'] = [{element: 'population', name: 'Population', description: '', suggested: true}];
  const NO_QUESTION = 'Your protocol has no question yet';
  const NO_PARTS = 'Your question has no parts yet';
  const NOT_SAVED = 'Your question is not saved yet';
  it.each([
    ['saved elements', {[QUESTION]: 'Do statins help?'}, POPULATION, null, 'Start from your question'],
    ['saved elements and an unsaved question', {}, POPULATION, 'Do statins help?', 'Start from your question'],
    ['a saved question without elements', {[QUESTION]: 'Do statins help?'}, [], null, NO_PARTS],
    ['only an unsaved question', {}, [], 'Do statins help?', NOT_SAVED],
    ['no question', {}, [], null, NO_QUESTION],
    ['a question emptied and not saved', {[QUESTION]: 'Do statins help?'}, [], '  ', NO_PARTS],
  ])('the start screen builds only from the parts the server read, else says what is missing: %s', async (_, values, concepts, typed, title) => {
    open({path: DOCUMENT_PATH, strategy: null, concepts, protocol: createProtocolServer(values)});
    if (typed !== null) fireEvent.change(await screen.findByLabelText('Review question'), {target: {value: typed}});
    await press('Strategy view');
    expect(await screen.findByRole('region', {name: title})).toBeVisible();
    expect(screen.queryAllByRole('button', {name: /^Build with/})).toHaveLength(concepts?.length ? 1 : 0);
    expect(screen.queryAllByRole('button', {name: 'Start with an empty concept'})).toHaveLength(concepts?.length ? 0 : 1);
    // Logging a search stays in Sources.
    expect(screen.queryByRole('button', {name: 'Log a search I already ran'})).toBeNull();
  });

  it.each([
    ['a reviewer has no', false],
    ['a manager has', true],
  ])('%s Write the strategy in the protocol', async (_, can_edit) => {
    open({strategy: null, read: (stored) => ({...stored, can_edit})});
    await screen.findByRole('button', {name: 'Start with an empty concept'});
    expect(screen.queryAllByRole('button', {name: 'Write the strategy in the protocol'})).toHaveLength(can_edit ? 1 : 0);
  });

  it.each([
    ['no question', {}, 'Write your question', QUESTION],
    ['a question without parts', {[QUESTION]: 'Do statins help?'}, 'Fill in the parts', 'picots.population.description'],
  ] as const)('leads to where it is written: %s', async (_, values, name, key) => {
    open({strategy: null, protocol: createProtocolServer(values)});
    await press(name);
    await waitFor(() => expect(document.getElementById(fieldId(key))).toHaveFocus());
  });

  it.each([
    ['edited and not saved', 'asthma', 1],
    ['untouched', null, 0],
  ])('the search text of the protocol, %s: said only when it has edits', async (_, typed, times) => {
    open({path: DOCUMENT_PATH, strategy: null, protocol: createProtocolServer({})});
    const field = await screen.findByLabelText('Search strategy');
    if (typed) fireEvent.change(field, {target: {value: typed}});
    await press('Strategy view');
    await screen.findByRole('region', {name: NO_QUESTION});
    expect(screen.queryAllByText(/^The search text in the protocol has changes that are not saved/)).toHaveLength(times);
  });

  it('a reviewer is not sent to a protocol they cannot edit', async () => {
    open({strategy: null, read: (stored) => ({...stored, can_edit: false})});
    const block = within(await screen.findByRole('region', {name: NO_QUESTION}));
    expect(block.getAllByRole('button').map((one) => one.textContent)).toEqual(['Start with an empty concept']);
    expect(block.getByText('Start with an empty concept and name it yourself.')).toBeVisible();
  });

  it('the results pane is measured from the view', async () => {
    open();
    const pane = await screen.findByRole('complementary');
    expect(pane).toHaveClass('@[56rem]/strategy:max-h-[calc(100cqh-1rem)]');
    expect(pane.className).not.toContain('100dvh');
    expect(pane.closest('.\\[container-type\\:size\\]')).toHaveClass('overflow-y-auto');
  });
});
