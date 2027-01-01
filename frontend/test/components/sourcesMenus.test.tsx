/** The menu of a run, the one menu that adds a search, and the way from an empty Articles list to Sources. */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {focusManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {BrowserRouter, Route, Routes} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
const member = vi.hoisted(() => ({role: 'manager'}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: member.role, isManager: member.role === 'manager', loading: false}),
}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => ({data: null})}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(async () => ({ok: true, data: {id: 'p1', name: 'P'}})),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/services/articlesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/articlesService')>()),
  fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: []})),
}));

import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {localToday} from '@/lib/search/sources';
import ProjectView from '@/pages/ProjectView';
import {loadProjectArticles} from '@/services/projectsService';
import type {SearchRow} from '@/services/searchService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {clearAllStrategyDrafts, patchStrategyDraft} from '@/stores/strategyDrafts';
import {protocolHolding, QUERY, serveRuns, settle} from '@/test/helpers/pubmedRow';
import {
  ADD,
  addButton,
  addSearch,
  blocksStrategy,
  checkRead,
  lostAnswer,
  protocolNaming,
  refusal,
  renderSearch,
  rowAction,
  rowActions,
  searchRow,
  searchStarted,
  serveRegister,
  servePubmed,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const PASTE = 'Paste a PubMed query';
const LOG = 'Log a search I already ran';
const REGISTER = 'Search ClinicalTrials.gov';
const UPDATE = 'Update search';
const REPEAT = 'Repeat the exact query';
const STALE = 'The query changed after this box was opened. Close it and choose Update search again.';
const DIFFERS = 'This query differs from the one of the last run.';
const NOT_SAVED = 'Not in the protocol yet. Save it to the protocol in Search.';
const UNREAD = 'Could not read the searches. Nothing runs until they are read.';

const ran = (over: Partial<SearchRow> = {}) =>
  searchRow({id: 'ran', source: 'pubmed', query_origin: 'run_here', query_text: 'old[tiab]', can_change: true, ...over});

interface Start {
  protocol?: ReturnType<typeof protocolHolding>;
  working?: ReturnType<typeof strategyRead> | null;
  rows?: SearchRow[];
  canReview?: boolean;
}
async function start({protocol = protocolHolding(), working = null, rows = [ran()], canReview = true}: Start = {}) {
  const pubmed = servePubmed();
  const runs = serveRuns();
  const served = {rows};
  const list = serveSearches(() => served.rows, canReview);
  serveStrategy(working, {canReview});
  renderSearch(undefined, {protocol});
  await screen.findByRole('region', {name: 'Registers'});
  await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(0));
  await settle();
  return {protocol, pubmed, runs, served, list};
}

const panel = () => within(screen.getByRole('region', {name: /^(Update search|Repeat the exact query)$/}));
const box = () => screen.findByRole('textbox', {name: 'PubMed query'});
const run = () => panel().getByRole('button', {name: /^Run/});
async function check() {
  await userEvent.click(panel().getByRole('button', {name: 'Check on PubMed'}));
  return panel().findByRole('button', {name: /^Run and import/});
}
const isOn = () => waitFor(() => expect(run()).toHaveAttribute('aria-disabled', 'false'));
const lookAgain = async () => {
  await act(() => focusManager.setFocused(false));
  await act(() => focusManager.setFocused(true));
};

beforeEach(() => {
  member.role = 'manager';
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
});
afterEach(() => {
  focusManager.setFocused(undefined);
  act(() => clearAllStrategyDrafts());
});

describe('Update search', () => {
  it("opens the protocol's query with its notes, and runs it with its version", async () => {
    const document = {
      ...blocksStrategy(word('heart failure')),
      limits: {dates: {from_date: null, to_date: '2020-12-31', reason: 'x'}, languages: null, types: null, humans: null},
    } as never;
    const {pubmed, runs, served} = await start({protocol: protocolHolding({document})});
    await rowAction(UPDATE, 'ran');
    expect(await box()).toHaveValue(QUERY);
    expect(await box()).toHaveFocus();
    expect(await box()).toHaveAccessibleDescription(
      `${DIFFERS} This query stops at Dec 31, 2020, so it leaves out later records.`,
    );
    expect(pubmed.checks).toEqual([]);
    await check();
    await isOn();
    runs.answer = () => {
      served.rows = [ran({id: 'new', query_text: QUERY, searched_on: '2026-12-27'}), ran()];
      return searchStarted();
    };
    await userEvent.click(run());
    await waitFor(() => expect(shownRun('new')).toHaveFocus());
    expect(runs.bodies).toEqual([{query_text: QUERY, strategy_version: 4, searched_on: localToday()}]);
    await waitFor(() => expect(screen.queryByRole('region', {name: UPDATE})).toBeNull());
  });

  it('with nothing in the protocol opens the working strategy, and says first that it is not there', async () => {
    const {runs} = await start({protocol: protocolNaming('PubMed'), working: strategyRead(textStrategy('asthma[tiab]'), 7)});
    await rowAction(UPDATE, 'ran');
    expect(await box()).toHaveAccessibleDescription(`${NOT_SAVED} ${DIFFERS}`);
    await check();
    await isOn();
    await userEvent.click(run());
    await waitFor(() => expect(runs.bodies).toMatchObject([{query_text: 'asthma[tiab]', strategy_version: 7}]));
  });

  it('of a working strategy with unsaved changes says so', async () => {
    const working = strategyRead(textStrategy('asthma[tiab]'), 7);
    await start({protocol: protocolNaming('PubMed'), working});
    act(() => patchStrategyDraft('p1', {local: {document: textStrategy('asthma[tiab] OR wheeze'), base: working}}));
    await rowAction(UPDATE, 'ran');
    expect(await box()).toHaveValue('asthma[tiab]');
    expect(await box()).toHaveAccessibleDescription(
      `${NOT_SAVED} The strategy in Search has changes that are not saved. ${DIFFERS}`,
    );
  });

  it('edited, it runs without a version', async () => {
    const {runs, protocol} = await start();
    await rowAction(UPDATE, 'ran');
    fireEvent.change(await box(), {target: {value: `${QUERY} AND 2020[dp]`}});
    await check();
    // What the protocol says by now is nothing to a text of the person's own.
    protocol.query.read = {...protocol.query.read, query_text: 'new[tiab]', strategy_version: 5};
    await userEvent.click(run());
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
    expect(runs.bodies[0]).toMatchObject({query_text: `${QUERY} AND 2020[dp]`});
    expect((runs.bodies[0] as {strategy_version?: number}).strategy_version ?? null).toBeNull();
  });

  it('the protocol changed under the open box: Run is off, and says so', async () => {
    const {runs, protocol} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    protocol.query.read = {...protocol.query.read, query_text: 'new[tiab]', strategy_version: 5};
    await lookAgain();
    expect(await panel().findByText(STALE)).toBeInTheDocument();
    expect(run()).toHaveAttribute('aria-disabled', 'true');
    expect(run()).toHaveAccessibleDescription(STALE);
    await userEvent.click(run());
    await settle();
    expect(runs.bodies).toEqual([]);
    // As the line says.
    await userEvent.click(panel().getByRole('button', {name: 'Close'}));
    await rowAction(UPDATE, 'ran');
    expect(await box()).toHaveValue('new[tiab]');
    expect(screen.queryByText(STALE)).toBeNull();
  });

  it('the protocol changed between the read and the press: nothing is sent, and the box says why', async () => {
    const {runs, protocol} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    protocol.query.read = {...protocol.query.read, query_text: 'new[tiab]', strategy_version: 5};
    await userEvent.click(run());
    expect(await panel().findByText(STALE)).toBeInTheDocument();
    // Said once, not again as an error.
    expect(panel().queryByRole('alert')).toBeNull();
    expect(runs.bodies).toEqual([]);
  });

  it('a colleague updated it meanwhile: the unedited box sends nothing and says why', async () => {
    const {runs, served} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    served.rows = [ran({id: 'theirs', query_text: QUERY, searched_on: '2026-12-26'}), ran()];
    await userEvent.click(run());
    expect(await panel().findByRole('alert')).toHaveTextContent('PubMed was searched meanwhile. Nothing was run.');
    expect(await box()).toHaveValue(QUERY);
    expect(shownRun('theirs')).toBeInTheDocument();
    expect(runs.bodies).toEqual([]);
  });

  it("a colleague's run that the page already shows stops the update once", async () => {
    const {runs, served} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    served.rows = [ran({id: 'theirs', query_text: QUERY, searched_on: '2026-12-26'}), ran()];
    await lookAgain();
    await waitFor(() => expect(shownRun('theirs')).not.toBeNull());
    await isOn();
    await userEvent.click(run());
    expect(await panel().findByRole('alert')).toHaveTextContent('PubMed was searched meanwhile. Nothing was run.');
    expect(runs.bodies).toEqual([]);
    await userEvent.click(run());
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
  });

  it('while the two are read again Run is off, and it keeps the focus', async () => {
    const {runs, list} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    run().focus();
    const release = list.hold();
    await lookAgain();
    expect(run()).toHaveAttribute('aria-disabled', 'true');
    expect(run()).toHaveAccessibleDescription('Checking...');
    await userEvent.click(run());
    release();
    await isOn();
    expect(run()).toHaveFocus();
    expect(runs.bodies).toEqual([]);
  });

  it('the two cannot be read at the press: the box says it once, and Try again reads and runs nothing', async () => {
    const {runs, list} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    list.fail = lostAnswer;
    await userEvent.click(run());
    expect(await panel().findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
    expect(screen.getAllByText(UNREAD)).toHaveLength(1);
    expect(run()).toHaveAttribute('aria-disabled', 'true');
    list.fail = null;
    await userEvent.click(panel().getByRole('button', {name: 'Try again'}));
    await isOn();
    expect(await box()).toHaveFocus();
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(runs.bodies).toEqual([]);
  }, 10_000);

  it('the two could not be read at the press and are read again: nothing says any more that they were not', async () => {
    const {runs, list} = await start();
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    list.fail = lostAnswer;
    await userEvent.click(run());
    expect(await panel().findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
    list.fail = null;
    await lookAgain();
    await isOn();
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(runs.bodies).toEqual([]);
  }, 10_000);

  it('a refused update is not kept for the next box', async () => {
    const {runs} = await start();
    runs.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    await userEvent.click(run());
    expect(await panel().findByRole('alert')).toHaveTextContent('PubMed did not answer. Nothing was saved.');
    expect(usePubmedImportRuns.getState().refusedQueries.p1).toBeUndefined();
    await userEvent.click(panel().getByRole('button', {name: 'Close'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await addSearch(PASTE);
    expect(await box()).toHaveValue('');
  });

  it('closed and opened again during its run, the box is still the update', async () => {
    const {runs} = await start();
    const release = runs.hold();
    runs.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    await rowAction(UPDATE, 'ran');
    await check();
    await isOn();
    await userEvent.click(run());
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
    await userEvent.click(panel().getByRole('button', {name: 'Close'}));
    await addSearch(PASTE);
    expect(await box()).toHaveValue(QUERY);
    release();
    await panel().findByRole('alert');
    await check();
    await isOn();
    await userEvent.click(run());
    await waitFor(() => expect(runs.bodies).toHaveLength(2));
    expect(runs.bodies[1]).toMatchObject({query_text: QUERY, strategy_version: 4});
  });

  it('of a register opens its panel', async () => {
    serveRegister();
    await start({
      protocol: protocolHolding({document: blocksStrategy(word('asthma'))}),
      rows: [searchRow({id: 'reg', source: 'clinicaltrials', kind: 'register', query_origin: 'run_here'})],
    });
    await rowAction(UPDATE, 'reg');
    const heading = await screen.findByRole('heading', {name: REGISTER});
    expect(heading).toHaveFocus();
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    await waitFor(() => expect(within(shownRun('reg')!).getByRole('button', {name: 'More actions'})).toHaveFocus());
  });
});

it('Repeat the exact query opens the stored text, unchecked, and sends no version', async () => {
  const {pubmed, runs} = await start();
  await rowAction(REPEAT, 'ran');
  expect(await box()).toHaveValue('old[tiab]');
  expect(await box()).toHaveFocus();
  expect(await box()).not.toHaveAccessibleDescription();
  expect(pubmed.checks).toEqual([]);
  await check();
  await userEvent.click(run());
  await waitFor(() => expect(runs.bodies).toHaveLength(1));
  expect(runs.bodies[0]).toMatchObject({query_text: 'old[tiab]'});
  expect((runs.bodies[0] as {strategy_version?: number}).strategy_version ?? null).toBeNull();
});

describe('the menu by role and kind', () => {
  const logged = (over: Partial<SearchRow> = {}) => searchRow({id: 'ran', can_change: true, ...over});
  const gone = {withdrawn_at: '2026-12-02T10:00:00Z', withdrawn_by_name: 'Ana'};
  const ALL = [UPDATE, REPEAT, 'Add file', 'Log it again', 'Correct', 'Withdraw'];

  it.each<[string, Start, string[]]>([
    ['a PubMed search the person logged', {rows: [ran({query_origin: 'pasted'})]}, ALL],
    ['their own logged row', {rows: [logged()]}, ['Add file', 'Log it again', 'Correct', 'Withdraw']],
    ["another's", {rows: [logged({can_change: false})]}, ['Add file', 'Log it again']],
    ['a search run here', {}, [UPDATE, REPEAT, 'Withdraw']],
    ['a search run here, with nothing on offer', {protocol: protocolNaming('PubMed')}, [REPEAT, 'Withdraw']],
    ['one whose text was not kept', {rows: [ran({query_text: null})]}, [UPDATE, 'Withdraw']],
    ['a withdrawn run of PubMed', {rows: [ran(gone)]}, [REPEAT]],
    ['a withdrawn logged row', {rows: [logged(gone)]}, ['Log it again']],
    [
      'a withdrawn run of a register',
      {rows: [logged({...gone, source: 'clinicaltrials', kind: 'register', query_origin: 'run_here'})]},
      [],
    ],
    ['a viewer', {rows: [logged({can_change: false})], canReview: false}, []],
    ['a viewer on a run of PubMed', {rows: [ran({can_change: false})], canReview: false}, []],
  ])('%s', async (_name, given, items) => {
    await start(given);
    const fold = screen.queryByRole('button', {name: '1 withdrawn run, no longer reported as a source'});
    if (fold) await userEvent.click(fold);
    expect(await rowActions('ran')).toEqual(items);
  });

  it('an earlier run has no Update search', async () => {
    await start({rows: [ran({id: 'newest', searched_on: '2026-12-20'}), ran()]});
    await userEvent.click(screen.getByRole('button', {name: '1 other run, also counted in PRISMA'}));
    expect(await rowActions('newest')).toEqual([UPDATE, REPEAT, 'Withdraw']);
    expect(await rowActions('ran')).toEqual([REPEAT, 'Withdraw']);
  });
});

describe('Add files or log a search', () => {
  it.each([
    [PASTE, () => box()],
    [LOG, async () => screen.findByRole('combobox', {name: 'Where the references came from'})],
    [REGISTER, () => screen.findByRole('heading', {name: REGISTER})],
  ])('%s opens its panel, which takes the focus, and closing returns it to Add', async (entry, focused) => {
    await start();
    await addSearch(entry);
    const target = await focused();
    await waitFor(() => expect(target).toHaveFocus());
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    await waitFor(async () => expect(await addButton()).toHaveFocus());
  });

  it('Import files opens its dialog, which takes the focus, and closing returns it to Add', async () => {
    await start();
    await addSearch('Import files');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await userEvent.keyboard('{Escape}');
    await waitFor(async () => expect(await addButton()).toHaveFocus());
  });

  it('has the four entries in their order, one button, also with no search', async () => {
    await start({rows: [], protocol: protocolNaming()});
    expect(await screen.findByText('No search yet')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Build a search'})).toBeVisible();
    for (const name of [PASTE, LOG]) expect(screen.queryByRole('button', {name})).toBeNull();
    await userEvent.click(await addButton());
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Import files',
      PASTE,
      LOG,
      REGISTER,
    ]);
  });

  it('a viewer has no such button', async () => {
    await start({canReview: false});
    expect(screen.queryByRole('button', {name: ADD})).toBeNull();
  });

  it('Import files asks for the source and the new search is in its row', async () => {
    const {served} = await start({rows: []});
    const bodies: {search?: object}[] = [];
    const url = '*/api/v1/projects/:projectId/articles/import/ris';
    server.use(
      http.get(`${url}/seen`, () =>
        HttpResponse.json({ok: true, data: {imported_at: null, file_name: null, search: null}}),
      ),
      http.post(url, async ({request}) => {
        bodies.push((await request.json()) as {search?: object});
        served.rows = [searchRow({id: 'new', source: 'scopus', searched_on: localToday()})];
        const search = {id: 'new', source: 'scopus', source_label: null, searched_on: localToday()};
        const data = {sync_run_id: 'r1', created: 1, skipped: 0, failed: [], search, search_existed: false};
        return HttpResponse.json({ok: true, data});
      }),
    );
    await addSearch('Import files');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByText(/These references go to your search/)).toBeNull();
    const file = new File(['TY  - JOUR\nTI  - Study 1\nER  - \n'], 'a.ris');
    await userEvent.upload(document.getElementById('ris-file-input') as HTMLInputElement, file);
    await userEvent.click(await dialog.findByRole('combobox', {name: 'Where the references came from'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Scopus'}));
    await userEvent.click(dialog.getByRole('button', {name: /^Import \d/}));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].search).toEqual({source: 'scopus', searched_on: localToday()});
    await waitFor(() => expect(shownRun('new')).not.toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(shownRun('new')!).getByText('Scopus')).toBeInTheDocument();
  });

  it('asks before it replaces unsaved text', async () => {
    await start();
    await addSearch(PASTE);
    fireEvent.change(await box(), {target: {value: 'mine'}});
    await addSearch(LOG);
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    expect(await box()).toHaveValue('mine');
    await waitFor(async () => expect(await addButton()).toHaveFocus());
    await addSearch(LOG);
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    expect(await screen.findByRole('region', {name: LOG})).toBeInTheDocument();
  });
});

describe('an empty Articles list', () => {
  const PLANNED = 'Run planned searches';

  async function open({articles = [] as object[], protocol = protocolHolding()} = {}) {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: articles} as never);
    server.use(
      ...protocol.handlers,
      http.all('*/api/v1/projects/p1/*', () =>
        HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'x'}}, {status: 404}),
      ),
    );
    const pubmed = servePubmed();
    pubmed.answer = () => checkRead();
    const runs = serveRuns();
    serveSearches(() => []);
    serveStrategy(null);
    window.history.replaceState(null, '', '/projects/p1?tab=articles');
    render(
      <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}})}>
        <TooltipProvider>
          <BrowserRouter>
            <HeaderActionsProvider>
              <ProjectProvider>
                <Routes>
                  <Route path="/projects/:projectId" element={<ProjectView />} />
                </Routes>
              </ProjectProvider>
            </HeaderActionsProvider>
          </BrowserRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return {protocol, runs};
  }

  it('opens Sources, and no run starts', async () => {
    const {runs} = await open();
    await userEvent.click(await screen.findByRole('button', {name: PLANNED}));
    expect(await screen.findByRole('region', {name: 'Databases'})).toBeVisible();
    expect(new URLSearchParams(window.location.search).get('articlesTab')).toBe('sources');
    await settle();
    // The button that was pressed is hidden: the view it opened has the focus.
    expect(document.activeElement).toContainElement(screen.getByRole('region', {name: 'Databases'}));
    expect(document.body).not.toHaveFocus();
    expect(runs.bodies).toEqual([]);
  });

  it('nothing planned: no such button', async () => {
    const protocol = protocolNaming();
    await open({protocol});
    await screen.findByRole('button', {name: 'Import articles'});
    await waitFor(() => expect(protocol.query.gets).toBe(1));
    await settle();
    expect(screen.queryByRole('button', {name: PLANNED})).toBeNull();
  });

  it('a viewer is offered nothing, and told who adds the references', async () => {
    member.role = 'viewer';
    const protocol = protocolNaming('PubMed');
    await open({protocol});
    await screen.findByText('A manager or a reviewer adds the articles. They will show here.');
    await settle();
    expect(protocol.query.gets).toBe(0);
    expect(screen.queryByRole('button', {name: 'Import articles'})).toBeNull();
    expect(screen.queryByRole('button', {name: PLANNED})).toBeNull();
  });

  it('a list with articles asks nothing of the protocol', async () => {
    const {protocol} = await open({
      articles: [{id: 'a1', title: 'Alpha study', project_id: 'p1', authors: [], keywords: []}],
    });
    await screen.findByText('Alpha study');
    await settle();
    expect(protocol.query.gets).toBe(0);
    expect(screen.queryByRole('button', {name: PLANNED})).toBeNull();
  });
});

function shownRun(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-search-id="${id}"]`);
}
