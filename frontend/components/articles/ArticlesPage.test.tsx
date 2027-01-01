/** Articles and Sources are two views of one page, inside the real shell: each keeps what was done in it. */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import {BrowserRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn()}}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
const member = vi.hoisted(() => ({role: 'manager'}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: member.role, isManager: member.role === 'manager', loading: false}),
}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [{id: 'p1', name: 'P'}], isLoading: false, isError: false, refetch: vi.fn()}),
}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => ({data: null})}));
vi.mock('@/components/layout/SidebarFooter', () => ({SidebarFooter: () => null}));
vi.mock('@/components/navigation/NotificationCenter', () => ({NotificationCenter: () => null}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/services/articlesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/articlesService')>()),
  fetchArticle: vi.fn(),
  fetchArticleFiles: vi.fn(),
  fetchArticleIdsWithMainFile: vi.fn(),
  updateArticle: vi.fn(),
}));

import {AppShell} from '@/components/layout/AppShell';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {TooltipProvider} from '@/components/ui/tooltip';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import ProjectView from '@/pages/ProjectView';
import {articleSaved} from '@/test/helpers/articleSaves';
import {fetchArticle, fetchArticleFiles, fetchArticleIdsWithMainFile, updateArticle} from '@/services/articlesService';
import {queryDefaultOptions} from '@/lib/query-client';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {overviewFixture} from '@/test/helpers/overviewFixtures';
import {ADD, addButton, RUN_URL, searchRow, searchStarted, servePubmed, serveSearches, serveStrategy} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const ARTICLES = '/projects/p1?tab=articles';
const SOURCES = `${ARTICLES}&articlesTab=sources`;
const FORM = `${ARTICLES}&articleEditor=edit&articleId=a1`;

const article = (id: string, title: string) => ({
  id,
  title,
  project_id: 'p1',
  authors: ['Doe, Jane'],
  keywords: ['airway', 'heart'],
});
const LIST = [article('a1', 'Alpha study'), article('a2', 'Beta study')];

// The whole page is drawn, some of it many times over: slow on a busy machine.
vi.setConfig({testTimeout: 60_000});

let reads: ReturnType<typeof serveSearches>;
let client: QueryClient;

/** What the server knows of duplicates, at each read. */
function serveDuplicates(now: () => {checking: boolean; removed: string[]}) {
  const overview = overviewFixture();
  server.use(
    http.get('*/api/v1/projects/p1/screening/records', () =>
      HttpResponse.json({ok: true, data: {rows: [], removed_duplicate_ids: now().removed}}),
    ),
    http.get('*/api/v1/projects/p1/overview', () => {
      const {checking, removed} = now();
      const references = {...overview.references, checking_duplicates: checking, removed_duplicates: removed.length};
      return HttpResponse.json({ok: true, data: {...overview, references}});
    }),
  );
}

beforeEach(() => {
  member.role = 'manager';
  client = new QueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  usePubmedImportRuns.setState({runs: {}, searchRuns: {}, refusedQueries: {}});
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: {id: 'p1', name: 'P'}} as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: LIST} as never);
  vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValue({ok: true, data: []});
  vi.mocked(fetchArticleFiles).mockResolvedValue({ok: true, data: []});
  vi.mocked(fetchArticle).mockImplementation(
    async (id) => ({ok: true, data: LIST.find((one) => one.id === id)}) as never,
  );
  server.use(
    http.all('*/api/v1/projects/p1/*', () =>
      HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'x'}}, {status: 404}),
    ),
  );
  const answers = (path: string, data: object) =>
    http.all(`*/api/v1/projects/p1/${path}`, () => HttpResponse.json({ok: true, data}));
  server.use(
    answers('studies', {studies: [], overlap_flags: []}),
    answers('screening/records', {rows: [], removed_duplicate_ids: []}),
    answers('duplicates/removed/ids', {article_ids: []}),
    answers('external-selection', {items: [], count: 0, overlap_count: 0}),
    answers('external-selection/preview', {
      items: [{article_id: 'a1', title: 'Alpha study', status: 'will_enter'}],
      entering: 1,
      overlapping: 0,
      already_selected: 0,
      refused: 0,
    }),
  );
  serveStrategy();
  servePubmed();
  reads = serveSearches(() => [searchRow({can_change: true})]);
});

/** Opens the last address; the others are the entries before it. */
async function open(...paths: string[]) {
  window.history.replaceState(null, '', '/dashboard');
  for (const path of paths) window.history.pushState(null, '', path);
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <SidebarProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/projects/:projectId" element={<AppShell />}>
                <Route
                  index
                  element={
                    <ProjectProvider>
                      <ProjectView />
                    </ProjectProvider>
                  }
                />
              </Route>
              <Route path="*" element={null} />
            </Routes>
            <LeaveGuardDialog />
          </BrowserRouter>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  if (param('tab') === 'articles') await screen.findByRole('tablist', {name: 'Articles views'});
}

const param = (name: string) => new URLSearchParams(window.location.search).get(name);
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const inSidebar = async (name: string) =>
  userEvent.click(within(document.getElementById('sidebar')!).getByRole('button', {name}));
/**
 * jsdom has no layout, so react-resizable-panels takes every pointerdown as a hit on the split handle and
 * takes the focus: what needs the focus is reached without the pointer.
 */
async function type(element: HTMLElement, text: string) {
  act(() => element.focus());
  await userEvent.keyboard(text);
}
/** From the menu in the header of Sources. */
async function addPaste() {
  await type(await addButton(), '{Enter}');
  await type(await screen.findByRole('menuitem', {name: 'Paste a PubMed query'}), '{Enter}');
}
const tab = (name: string) => type(screen.getByRole('tab', {name}), '{Enter}');
const go = (way: 'back' | 'forward') =>
  act(async () => {
    window.history[way]();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

const toSources = async () => {
  await tab('Sources');
  await onSources();
};
const onSources = () => screen.findByRole('heading', {name: 'Databases'});
const onArticles = () => screen.findByPlaceholderText(/^Search…/);
const searchBox = () => screen.getByPlaceholderText<HTMLInputElement>(/^Search…/);
const tick = (title: string) => screen.findByRole('checkbox', {name: `Select ${title}`});
const queryBox = () => screen.findByRole('textbox', {name: 'PubMed query'});

const panel = () => screen.getByTestId('article-side-panel');
const typedTitle = () => within(panel()).getByText('Alpha study revised');
async function typeTitle() {
  await userEvent.click(await within(await screen.findByTestId('article-side-panel')).findByText('Alpha study'));
  await type(within(panel()).getByRole('textbox', {name: 'Title *'}), ' revised');
  await userEvent.keyboard('{Control>}{Enter}{/Control}');
  expect(typedTitle()).toBeVisible();
}
const noQuestion = () => expect(screen.queryByRole('alertdialog')).toBeNull();

describe('the two views', () => {
  it('opens on Articles, and Sources is not mounted until seen', async () => {
    await open(ARTICLES);
    await tick('Alpha study');
    expect(screen.getByRole('tab', {name: 'Articles'})).toHaveAttribute('aria-selected', 'true');
    expect(reads.count).toBe(0);
    await toSources();
    expect(param('articlesTab')).toBe('sources');
    expect(reads.count).toBe(1);
  });

  it('the article form, the search box, the filter and the selection survive a view change', async () => {
    await open(FORM);
    await typeTitle();
    await userEvent.click(await tick('Alpha study'));
    await userEvent.click(await tick('Beta study'));
    await press('Filter');
    await type(await screen.findByRole('textbox', {name: 'Authors'}), 'Doe');
    await userEvent.keyboard('{Escape}');
    await type(searchBox(), 'study');
    await toSources();
    expect(searchBox()).not.toBeVisible();
    await tab('Articles');
    noQuestion();
    expect(typedTitle()).toBeVisible();
    expect(searchBox()).toHaveValue('study');
    expect(await tick('Alpha study')).toBeChecked();
    expect(await tick('Beta study')).toBeChecked();
    await press(/^Filter/);
    expect(await screen.findByRole('textbox', {name: 'Authors'})).toHaveValue('Doe');
    expect(param('articleId')).toBe('a1');
  });

  it('articles imported in Sources are in the list on return', async () => {
    await open(ARTICLES);
    await tick('Alpha study');
    server.use(
      http.post(RUN_URL, () => HttpResponse.json({ok: true, data: searchStarted()}, {status: 202})),
      http.get('*/api/v1/projects/p1/imports/r1', () => {
        vi.mocked(loadProjectArticles).mockResolvedValue({
          ok: true,
          data: [...LIST, article('a3', 'Gamma study')],
        } as never);
        return HttpResponse.json({ok: true, data: {status: 'completed', sync_run_id: 'r1'}});
      }),
    );
    await toSources();
    await addPaste();
    await type(await queryBox(), 'asthma');
    await press('Check on PubMed');
    await press(/Run and import/);
    await waitFor(() => expect(param('searchPanel')).toBeNull());
    await tab('Articles');
    await tick('Gamma study');
  });

  it('leaves out the copies that a check removes after an import, and then offers the filter', async () => {
    const copy = article('a3', 'Gamma study');
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: [...LIST, copy]} as never);
    let checking = false;
    let removed: string[] = [];
    serveDuplicates(() => ({checking, removed}));
    await open(ARTICLES);
    await tick('Gamma study');

    // The import has ended and asked for the check.
    checking = true;
    act(() => void invalidateScreening(client, 'p1'));
    await waitFor(() => expect(client.getQueryData(screeningKeys.overview('p1'))).toMatchObject({references: {checking_duplicates: true}}));
    await tick('Gamma study');
    checking = false;
    removed = ['a3'];
    await waitFor(() => expect(screen.queryByRole('checkbox', {name: 'Select Gamma study'})).toBeNull(), {timeout: 10_000});
    await tick('Alpha study');
    await press('Filter');
    expect(await screen.findByText('Removed duplicates')).toBeInTheDocument();
  });

  it.each(['manager', 'reviewer', 'viewer'])('gives a %s the same list, count and filter, and asks for nothing that is refused', async (role) => {
    member.role = role;
    let refused = 0;
    serveDuplicates(() => ({checking: false, removed: ['a2']}));
    server.use(
      http.all('*/api/v1/projects/p1/duplicates/*', () => {
        refused += 1;
        return HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'x'}}, {status: 403});
      }),
    );
    await open(ARTICLES);
    await tick('Alpha study');
    expect(screen.queryByText('Beta study')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/^1 of 1 articles?$/)).toBeInTheDocument();
    await press('Filter');
    expect(await screen.findByText('Removed duplicates')).toBeInTheDocument();
    expect(refused).toBe(0);
  });

  it('leaves out what a check removed while another section was open', async () => {
    let removed: string[] = [];
    serveDuplicates(() => ({checking: false, removed}));
    await open(ARTICLES);
    await tick('Beta study');
    await inSidebar('Data extraction');
    await waitFor(() => expect(screen.queryByRole('checkbox', {name: 'Select Beta study'})).toBeNull());
    removed = ['a2'];
    await inSidebar('Articles');
    await tick('Alpha study');
    await waitFor(() => expect(screen.queryByRole('checkbox', {name: 'Select Beta study'})).toBeNull());
  });

  it('Add article from another section opens Articles, not Sources', async () => {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
    server.use(
      http.get('*/api/v1/projects/p1/overview', () =>
        HttpResponse.json({ok: true, data: overviewFixture({references: {total: 0, removed_duplicates: 0}})}),
      ),
    );
    // An address whose section changed by hand: `articlesTab` is still in it.
    await open('/projects/p1?tab=overview&articlesTab=sources');
    await press('Add manually');
    expect(param('articlesTab')).toBeNull();
    expect(param('tab')).toBe('articles');
    expect(param('articleEditor')).toBe('add');
    expect(await screen.findByTestId('article-side-panel')).toBeVisible();
  });
});

describe('an article form that was typed in', () => {
  it.each([
    ["the sidebar's Articles", () => inSidebar('Articles')],
    ['its shortcut', () => userEvent.keyboard('ga')],
    [
      'the phone drawer',
      async () => {
        await press('Open menu');
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Articles'}));
      },
    ],
    ['Back', () => go('back')],
  ])('%s, from Sources, finds the title as typed', async (_, back) => {
    await open(ARTICLES);
    await press('Alpha study');
    await typeTitle();
    // Sources is a new entry here, so Back has the article's to go to.
    act(() => window.history.pushState(null, '', FORM));
    await toSources();
    await back();
    await onArticles();
    await waitFor(() => expect(typedTitle()).toBeVisible());
    noQuestion();
    await waitFor(() => expect(param('articleId')).toBe('a1'));
    expect(param('articleEditor')).toBe('edit');
    expect(param('articlesTab')).not.toBe('sources');
  });

  it("Articles in the sidebar over a typed form asks", async () => {
    await open(FORM);
    await typeTitle();
    await inSidebar('Articles');
    await userEvent.click(
      within(await screen.findByRole('alertdialog', {name: 'Leave without saving?'})).getByRole('button', {
        name: 'Keep editing',
      }),
    );
    noQuestion();
    expect(typedTitle()).toBeVisible();
    expect(param('articleId')).toBe('a1');

    await inSidebar('Articles');
    await press('Leave without saving');
    await waitFor(() => expect(param('articleId')).toBeNull());
    noQuestion();
    expect(screen.queryByTestId('article-side-panel')).toBeNull();
    await tick('Alpha study');
  });

  it('without edits it shows the list and asks nothing', async () => {
    await open(FORM);
    await within(await screen.findByTestId('article-side-panel')).findByText('Alpha study');
    await inSidebar('Articles');
    await waitFor(() => expect(screen.queryByTestId('article-side-panel')).toBeNull());
    noQuestion();
    expect(param('articleId')).toBeNull();
  });

  it('Back and Add article ask too, and leaving goes where the person asked', async () => {
    await open(ARTICLES);
    await press('Alpha study');
    await typeTitle();
    await go('back');
    await press('Keep editing');
    expect(typedTitle()).toBeVisible();
    expect(param('articleId')).toBe('a1');
    await press('Add article');
    await press('Leave without saving');
    await waitFor(() => expect(param('articleEditor')).toBe('add'));
    noQuestion();
    expect(within(panel()).queryByText(/Alpha study/)).toBeNull();
  });

  it('a save that ends while Sources is shown closes the form and moves nobody', async () => {
    let release = () => {};
    vi.mocked(updateArticle).mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ok: true, data: {clash: [], now: {}}} as never);
      }),
    );
    await open(FORM);
    await typeTitle();
    await userEvent.click(within(panel()).getByRole('button', {name: /^Save/}));
    await waitFor(() => expect(updateArticle).toHaveBeenCalled());
    await toSources();
    await act(async () => release());
    await waitFor(() => expect(param('articleId')).toBeNull());
    expect(param('articlesTab')).toBe('sources');
    await tab('Articles');
    await tick('Alpha study');
    expect(screen.queryByTestId('article-side-panel')).toBeNull();
    noQuestion();
  });

  it("edits in both views are asked about in one question", async () => {
    await open(FORM);
    await typeTitle();
    await toSources();
    await addPaste();
    await type(await queryBox(), 'asthma');
    await inSidebar('Screening');
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
    expect(screen.getByRole('alertdialog', {name: 'Leave without saving?'})).toBeInTheDocument();
  });
});

describe('leaving the page with unsaved edits of an article', () => {
  const question = () => screen.findByRole('alertdialog', {name: 'Leave without saving?'});
  const title = () => within(panel()).getByRole('textbox', {name: 'Title *'});
  const tabClosingAsks = () => !window.dispatchEvent(new Event('beforeunload', {cancelable: true}));

  it.each([
    ['the sidebar', () => inSidebar('Screening')],
    ['a shortcut', () => userEvent.keyboard('gt')],
  ])('%s asks, and Keep editing finds them as typed', async (_, leave) => {
    await open(FORM);
    await typeTitle();
    await leave();
    await question();
    expect(param('tab')).toBe('articles');
    await press('Keep editing');
    expect(typedTitle()).toBeVisible();
    expect(param('articleId')).toBe('a1');
  });

  it('a text still in its box counts, also for a reload; Escape takes it back', async () => {
    await open(FORM);
    await userEvent.click(await within(await screen.findByTestId('article-side-panel')).findByText('Alpha study'));
    expect(tabClosingAsks()).toBe(false);
    await type(title(), ' re');
    expect(tabClosingAsks()).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(tabClosingAsks()).toBe(false);
  });

  it('a new article asks too', async () => {
    await open('/projects/p1?tab=articles&articleEditor=add');
    await type(await screen.findByRole('textbox', {name: 'New keyword'}), 'sepsis');
    await inSidebar('Screening');
    await question();
    expect(param('articleEditor')).toBe('add');
  });

  it('Save and leave saves the article, then goes', async () => {
    vi.mocked(updateArticle).mockImplementation(articleSaved);
    await open(FORM);
    await typeTitle();
    await inSidebar('Screening');
    await press('Save and leave');
    await waitFor(() => expect(param('tab')).toBe('screening'));
    expect(updateArticle).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'a1', {title: 'Alpha study revised'}, expect.anything());
    noQuestion();
  });

  it('without a title it does not save: the person stays, at the title', async () => {
    await open(FORM);
    await typeTitle();
    await userEvent.click(typedTitle());
    await userEvent.clear(title());
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    await inSidebar('Screening');
    await press('Save and leave');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const box = within(panel()).getByLabelText('Title *');
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toBeInvalid();
    expect(param('tab')).toBe('articles');
    expect(updateArticle).not.toHaveBeenCalled();
    expect(tabClosingAsks()).toBe(true);
  });

  it('a save that the server refuses, asked from Sources, brings the form back as typed', async () => {
    vi.mocked(updateArticle).mockResolvedValue({ok: false, error: {message: 'offline'}} as never);
    await open(FORM);
    await typeTitle();
    await toSources();
    await inSidebar('Screening');
    await press('Save and leave');
    await onArticles();
    await waitFor(() => expect(typedTitle()).toBeVisible());
    expect(param('tab')).toBe('articles');
    noQuestion();
  });
});

describe('the keys and the header', () => {
  it('on Sources the shortcuts of Articles do nothing', async () => {
    await open(FORM);
    await userEvent.click(await tick('Alpha study'));
    await toSources();
    const sources = screen.getByRole('tab', {name: 'Sources'});
    expect(sources).toHaveFocus();
    const keys = [
      {key: 'f', ctrlKey: true},
      {key: 'f'},
      {key: 'a', ctrlKey: true},
      {key: 'B', ctrlKey: true, shiftKey: true},
      {key: 'Escape'},
    ];
    for (const key of keys) expect(fireEvent.keyDown(sources, key)).toBe(true);
    expect(sources).toHaveFocus();
    await tab('Articles');
    expect(await tick('Alpha study')).toBeChecked();
    expect(await tick('Beta study')).not.toBeChecked();
    expect(panel()).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(searchBox()).not.toHaveFocus();
  });

  it('on Sources the panel toggle is gone, and the header has the actions of Sources', async () => {
    await open(ARTICLES);
    await screen.findByRole('button', {name: /Toggle the article panel/});
    expect(screen.queryByRole('button', {name: ADD})).toBeNull();
    await toSources();
    await addButton();
    expect(screen.queryByRole('button', {name: /Toggle the article panel/})).toBeNull();
    await tab('Articles');
    await screen.findByRole('button', {name: /Toggle the article panel/});
    expect(screen.queryByRole('button', {name: ADD})).toBeNull();
  });
});

describe('a dialog open in one view never stands over the other', () => {
  it('the delete question of Articles', async () => {
    await open(SOURCES, ARTICLES);
    await tick('Alpha study');
    await userEvent.click(screen.getAllByRole('button', {name: 'Article actions'})[0]);
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Delete'}));
    await screen.findByRole('alertdialog');
    await go('back');
    await onSources();
    noQuestion();
    await go('forward');
    await screen.findByRole('alertdialog');
  });

  it('a correction in Sources, with its typed date', async () => {
    await open(ARTICLES, SOURCES);
    await onSources();
    await press('More actions');
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Correct'}));
    const date = () => within(screen.getByRole('dialog')).getByLabelText('Date of the search');
    await screen.findByRole('dialog');
    fireEvent.change(date(), {target: {value: '2026-11-05'}});
    await go('back');
    await onArticles();
    expect(screen.queryByRole('dialog')).toBeNull();
    await go('forward');
    await screen.findByRole('dialog');
    expect(date()).toHaveValue('2026-11-05');
  });

  it('the external selection keeps its source, date and note', async () => {
    await open(SOURCES, ARTICLES);
    await userEvent.click(await tick('Alpha study'));
    await userEvent.click(await tick('Beta study'));
    await press('Mark as externally selected');
    const field = (name: string) => within(screen.getByRole('dialog')).getByLabelText(name);
    await screen.findByRole('dialog');
    await type(field('Source'), 'Hand search');
    fireEvent.change(field('Selection date'), {target: {value: '2026-11-05'}});
    await type(field('Note'), 'By Ana');
    await go('back');
    await onSources();
    expect(screen.queryByRole('dialog')).toBeNull();
    await go('forward');
    await screen.findByRole('dialog');
    expect(field('Source')).toHaveValue('Hand search');
    expect(field('Selection date')).toHaveValue('2026-11-05');
    expect(field('Note')).toHaveValue('By Ana');

    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await press('Mark as externally selected');
    await screen.findByRole('dialog');
    expect(field('Source')).toHaveValue('');
    expect(field('Selection date')).toHaveValue('');
    expect(field('Note')).toHaveValue('');
  });

  it.each(['Flag suspected overlap', 'Link a related report'])(
    "the report search keeps its text: %s",
    async (action) => {
      await open(SOURCES, `${FORM}&articleView=related`);
      await press(action);
      const search = () => screen.findByRole('searchbox', {name: 'Search the project reports'});
      await type(await search(), 'beta');
      await go('back');
      await onSources();
      expect(screen.queryByRole('dialog')).toBeNull();
      await go('forward');
      expect(await search()).toHaveValue('beta');
    },
  );

  it.each([
    ['Source', () => screen.findByRole('searchbox', {name: 'Search options'})],
    ['Keywords', () => screen.findByPlaceholderText('Search keywords…')],
  ])("the filter's option search keeps its text: %s", async (field, search) => {
    await open(SOURCES, ARTICLES);
    await tick('Alpha study');
    await press('Filter');
    await userEvent.click(await screen.findByLabelText(field));
    await type(await search(), 'ai');
    await go('back');
    await onSources();
    expect(screen.queryByRole('dialog')).toBeNull();
    await go('forward');
    expect(await search()).toHaveValue('ai');
  });
});

describe('a query typed in the paste panel', () => {
  async function typeQuery(...paths: string[]) {
    await open(...paths);
    await onSources();
    await addPaste();
    await type(await queryBox(), 'asthma');
  }

  it('a pasted query stays through a view change and asks nothing', async () => {
    await typeQuery(SOURCES);
    await tab('Articles');
    await onArticles();
    noQuestion();
    await tab('Sources');
    expect(await queryBox()).toHaveValue('asthma');
    expect(param('searchPanel')).toBe('paste');

    await inSidebar('Articles');
    await onArticles();
    noQuestion();
    expect(param('searchPanel')).toBeNull();
    await tab('Sources');
    expect(await queryBox()).toHaveValue('asthma');
    await waitFor(() => expect(param('searchPanel')).toBe('paste'));
    noQuestion();
  });

  it('leaving the page with it asks once', async () => {
    await typeQuery(SOURCES);
    await tab('Articles');
    await inSidebar('Screening');
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
    await press('Leave without saving');
    await waitFor(() => expect(param('tab')).toBe('screening'));
    noQuestion();
  });

  it('Back inside Sources asks, and Keep editing keeps the panel', async () => {
    await typeQuery(SOURCES);
    await go('back');
    await press('Keep editing');
    expect(await queryBox()).toHaveValue('asthma');
    expect(param('searchPanel')).toBe('paste');
  });
});
