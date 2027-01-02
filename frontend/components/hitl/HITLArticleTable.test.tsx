/**
 * The article list of Extraction and Quality: rows, statuses, states, scope,
 * batches and windowing.
 *
 * The whole row opens the article, but the row itself is not a control: a
 * stretched overlay button in the title cell is (WAI-ARIA forbids a
 * `role="button"` row that contains the Start/View/Continue action button).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ReviewKind } from '@/lib/comparison/permissions';
import { t } from '@/lib/copy';

// BatchSelectionBar renders RunAIBatchDialog, which pulls in the typed api
// client, which imports the supabase client at module load. With no VITE_
// env in the CI vitest job that throws `supabaseUrl is required`.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));

const { facts, startBatch, useAuthMock, structure, values, structureRefetch, valuesRefetch, articleList, scopeIds, requiredLeft } = vi.hoisted(() => ({
  requiredLeft: { current: 0 },
  facts: { current: [] as [string, unknown][] }, startBatch: vi.fn(), useAuthMock: vi.fn(), structureRefetch: vi.fn(), valuesRefetch: vi.fn(),
  structure: { isLoading: false, isError: false }, values: { isLoading: false, isError: false },
  articleList: { empty: false, fail: false, pending: false, many: 0, reads: 0 },
  scopeIds: { current: ['a-new', 'a-wip', 'a-done'] },
}));
const AUTH_USER = { user: { id: 'user-1' }, loading: false };
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => useAuthMock() }));

vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: async (_p: string, scope: string) => ({
    ok: true,
    data: { scope, ids: scopeIds.current, count: scopeIds.current.length, screening: 'unconfigured', awaiting_full_text: 0 },
  }),
}));

vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: async () => {
    articleList.reads += 1;
    if (articleList.pending) return new Promise(() => {});
    if (articleList.many) {
      return {
        ok: true,
        data: Array.from({ length: articleList.many }, (_, i) => ({
          id: `m${i}`, title: `Article ${i}`, authors: [], publication_year: 2020, created_at: '2026-01-01T00:00:00Z',
        })),
      };
    }
    if (articleList.fail) return { ok: false, error: new Error('rows failed') };
    return {
      ok: true,
      data: articleList.empty
        ? []
        : [
            { id: 'a-new', title: 'Fresh article', authors: [], publication_year: null, created_at: '2026-01-03T00:00:00Z' },
            { id: 'a-wip', title: 'Half done', authors: ['Doe'], publication_year: 2024, created_at: '2026-01-02T00:00:00Z' },
            { id: 'a-done', title: 'All done', authors: ['Roe'], publication_year: 2023, created_at: '2026-01-01T00:00:00Z' },
          ],
    };
  },
}));

vi.mock('@/hooks/extraction/useActiveTemplateStructure', () => ({
  useActiveTemplateStructure: () => ({ entityTypes: [], error: null, refetch: structureRefetch, ...structure }),
}));
vi.mock('@/hooks/extraction/useArticleExtractionValues', () => ({
  useArticleExtractionValues: () => ({
    valuesByArticle: new Map(facts.current),
    isUnavailable: false, refetch: valuesRefetch, ...values,
  }),
}));

// The share of an article in progress and what is left of a finished one; their rules have their own tests.
vi.mock('@/lib/qa/scopedProgress', () => ({ scopedRowProgress: () => 40, scopedRequiredLeft: () => requiredLeft.current }));

const { activeBatches, batchDetail } = vi.hoisted(() => ({
  activeBatches: { data: undefined as unknown },
  batchDetail: { data: undefined as unknown },
}));
vi.mock('@/hooks/extraction/useExtractionBatches', () => ({
  useActiveBatches: () => ({ data: activeBatches.data }),
  useBatchDetail: () => ({ data: batchDetail.data }),
  useStartBatch: () => ({ mutate: startBatch, isPending: false }),
  useCancelBatch: () => ({ mutate: vi.fn(), isPending: false }),
  useResumeBatch: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useLlmEngine: () => ({ data: undefined, isLoading: false, isError: false }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({ role: 'manager', isManager: true, loading: false }),
}));

import { HITLArticleTable } from '@/components/hitl/HITLArticleTable';

function LocationProbe() {
  const location = useLocation();
  return (
    <>
      <div data-testid="probe-pathname">{location.pathname}</div>
      <div data-testid="probe-search">{location.search}</div>
    </>
  );
}

interface Over { kind?: ReviewKind; canAnswer?: boolean }

function renderTable(toolbarActions?: ReactNode, toolbarLeading?: ReactNode, { kind = 'quality_assessment', canAnswer = true }: Over = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/list']}>
        <Routes>
          <Route path="/list" element={<HITLArticleTable kind={kind} projectId="p1" templateId="t1" scope="all" canAnswer={canAnswer}
            rowActionHref={(articleId) => `/open/${articleId}`}
            toolbarActions={toolbarActions} toolbarLeading={toolbarLeading} />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(ui());
  return { rerender: () => view.rerender(ui()), queryClient };
}

const own = (stage: string | null, over: object = {}) =>
  ({ stage, finished_by_caller: false, ready_to_compare: null, others: null, published_unanswered: 0, instances: [{ id: 'i' }], values: [], ...over });

const openControl = (title: string) =>
  screen.findByRole('button', { name: `Open assessment for ${title}` });

beforeEach(() => {
  vi.clearAllMocks(); activeBatches.data = undefined; batchDetail.data = undefined; useAuthMock.mockReturnValue(AUTH_USER); Object.assign(structure, { isLoading: false, isError: false }); Object.assign(values, { isLoading: false, isError: false });
  Object.assign(articleList, { empty: false, fail: false, pending: false, many: 0, reads: 0 });
  facts.current = [
    ['a-wip', own('extract', { values: [{}] })],
    ['a-done', own('extract', { values: [{}], finished_by_caller: true })],
  ];
  scopeIds.current = ['a-new', 'a-wip', 'a-done'];
  requiredLeft.current = 0;
});

const ROW = 'hitl-quality_assessment-row-';
const row = (id: string) => screen.getByTestId(`${ROW}${id}`);
const rowIds = () => screen.getAllByTestId(/-row-(?!action)/).map((el) => el.dataset.testid!.split('-row-')[1]);

describe('HITLArticleTable rows', () => {
  it('opens the article when the row control is clicked', async () => {
    const user = userEvent.setup();
    renderTable();

    await user.click(await openControl('Half done'));

    await waitFor(() =>
      expect(screen.getByTestId('probe-pathname')).toHaveTextContent('/open/a-wip'),
    );
  });

  it.each([['{Enter}'], [' ']])('opens the article from the keyboard (%s)', async (key) => {
    const user = userEvent.setup();
    renderTable();

    (await openControl('All done')).focus();
    await user.keyboard(key);

    await waitFor(() =>
      expect(screen.getByTestId('probe-pathname')).toHaveTextContent('/open/a-done'),
    );
  });

  it('does not nest the action button inside another control', async () => {
    renderTable();
    const control = await openControl('Half done');
    const row = screen.getByTestId('hitl-quality_assessment-row-a-wip');

    expect(row).not.toHaveAttribute('role', 'button');
    expect(row).not.toHaveAttribute('tabindex');
    expect(within(control).queryByRole('button')).toBeNull();
    expect(control.parentElement?.closest('button, [role="button"]')).toBeNull();
    expect(
      screen.getByTestId('hitl-quality_assessment-row-action-a-wip').parentElement?.closest('button, [role="button"]'),
    ).toBeNull();
  });

  it('labels the action Start, Continue or View by status', async () => {
    renderTable();
    await openControl('Fresh article');

    const action = (id: string) =>
      screen.getByTestId(`hitl-quality_assessment-row-action-${id}`);
    expect(action('a-new')).toHaveAccessibleName('Start');
    expect(action('a-wip')).toHaveAccessibleName('Continue');
    expect(action('a-done')).toHaveAccessibleName('View');
  });

  it.each([
    ['somebody who works on it alone', 'none', 'Next: you publish it'],
    ['somebody alone where a person who left had worked', 'left', 'Next: you start consensus'],
    ['a manager on a team', 'team', 'Next: you start consensus'],
    ['a reviewer, who is told of nobody', null, 'Next: a manager or a consensus member compares'],
  ])('tells %s what comes after their part, under finished articles only', async (_who, others, line) => {
    facts.current = [
      ['a-wip', own('extract', { values: [{}], others })],
      ['a-done', own('extract', { values: [{}], finished_by_caller: true, others })],
    ];
    renderTable();
    await openControl('All done');
    expect(row('a-done')).toHaveTextContent(`You finished${line}`);
    expect(screen.getAllByText(/^Next: /)).toHaveLength(1);
  });

  it.each([[1, '1 required question without your answer'], [3, '3 required questions without your answer']])(
    'says of a finished article that %i required questions have no answer of the person, before who acts next',
    async (left, line) => {
      requiredLeft.current = left;
      renderTable();
      await openControl('All done');
      expect(row('a-done')).toHaveTextContent(`You finished${line}`);
      expect(row('a-wip')).not.toHaveTextContent('without your answer');
      expect(screen.queryByText(/^Next: /)).toBeNull();
    });

  it('says it of an article ready to compare too, to somebody who finished there', async () => {
    requiredLeft.current = 1;
    facts.current = [
      ['a-wip', own('extract', { ready_to_compare: true })],
      ['a-done', own('extract', { ready_to_compare: true, finished_by_caller: true })],
    ];
    renderTable();
    await openControl('All done');
    expect(row('a-done')).toHaveTextContent('Ready to compare1 required question without your answer');
    expect(row('a-wip')).not.toHaveTextContent('without your answer');
  });

  it.each([[1, '1 required question without an answer'], [2, '2 required questions without an answer']])(
    'says of a published assessment that it left %i', async (left, line) => {
      facts.current = [['a-done', own('finalized', { published_unanswered: left })]];
      renderTable();
      await openControl('All done');
      expect(row('a-done')).toHaveTextContent(`Published${line}`);
    });

  it('gives somebody who may only look nothing to do', async () => {
    const user = userEvent.setup();
    renderTable(undefined, undefined, { canAnswer: false });
    await openControl('Fresh article');
    for (const id of ['a-new', 'a-wip', 'a-done']) expect(row(id)).toHaveTextContent('Not finished yet');
    await user.click(screen.getByRole('button', { name: /^filter/i }));
    await user.click(await screen.findByRole('button', { name: 'Status' }));
    await screen.findByRole('checkbox', { name: 'Not finished yet' });
    expect(screen.queryByRole('checkbox', { name: 'To do' })).toBeNull();
  });

  it('offers only View to somebody who may not answer', async () => {
    renderTable(undefined, undefined, { canAnswer: false });
    await openControl('Fresh article');
    for (const id of ['a-new', 'a-wip', 'a-done']) {
      expect(screen.getByTestId(`hitl-quality_assessment-row-action-${id}`)).toHaveAccessibleName('View');
    }
  });

  it('names the extraction in the extraction list', async () => {
    renderTable(undefined, undefined, { kind: 'extraction' });
    expect(await screen.findByRole('button', { name: 'Open extraction for Half done' })).toBeInTheDocument();
    expect(screen.getByTestId('hitl-extraction-row-a-wip')).toBeInTheDocument();
  });

  it('shows an em dash for missing authors and year', async () => {
    renderTable();
    await openControl('Fresh article');

    const row = screen.getByTestId('hitl-quality_assessment-row-a-new');
    expect(within(row).getAllByText('—')).toHaveLength(2);
    expect(within(row).queryByText('N/A')).toBeNull();
  });
});

describe('HITLArticleTable status', () => {
  beforeEach(() => {
    facts.current = [
      ['a-new', own('consensus', { values: [{}] })],
      ['a-wip', own('extract', { values: [{}] })],
      ['a-done', own('finalized')],
    ];
  });

  it('shows the stage once there is one, and the caller own share before it', async () => {
    renderTable();
    await openControl('Half done');
    expect(within(row('a-new')).getByText('In consensus')).toBeInTheDocument();
    expect(within(row('a-wip')).getByText('In progress · 40%')).toBeInTheDocument();
    expect(within(row('a-done')).getByText('Published')).toBeInTheDocument();
  });

  it('says nothing of an article that only a colleague opened or answered', async () => {
    facts.current = [['a-wip', own('extract')]];
    renderTable();
    await openControl('Half done');
    expect(within(row('a-wip')).getByText('To do')).toBeInTheDocument();
    expect(screen.getByTestId('hitl-quality_assessment-row-action-a-wip')).toHaveAccessibleName('Start');
  });

  it('tells a manager what is ready to compare, and lets them list only that', async () => {
    const user = userEvent.setup();
    facts.current = [
      ['a-new', own('extract', { ready_to_compare: false })],
      ['a-wip', own('extract', { ready_to_compare: true })],
    ];
    renderTable();
    await openControl('Half done');
    expect(within(row('a-wip')).getByText('Ready to compare')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^filter/i }));
    await user.click(await screen.findByRole('button', { name: 'Status' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Ready to compare' }));
    expect(rowIds()).toEqual(['a-wip']);
  });

  it('offers a reviewer no such filter', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');
    await user.click(screen.getByRole('button', { name: /^filter/i }));
    await user.click(await screen.findByRole('button', { name: 'Status' }));
    expect(await screen.findByRole('checkbox', { name: 'You finished' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Ready to compare' })).toBeNull();
  });

  it('filters by status, and a filter that matches nothing offers to clear it', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');
    await user.click(screen.getByRole('button', { name: /^filter/i }));
    await user.click(await screen.findByRole('button', { name: 'Status' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Published' }));
    expect(rowIds()).toEqual(['a-done']);
    await user.click(screen.getByRole('checkbox', { name: 'Published' }));
    await user.click(screen.getByRole('checkbox', { name: 'You finished' }));
    expect(await screen.findByText(t('extraction', 'tableNoArticles'))).toBeInTheDocument();
    await user.keyboard('{Escape}{Escape}');
    await user.click(screen.getByRole('button', { name: t('extraction', 'tableClearFilters') }));
    expect(rowIds()).toHaveLength(3);
  });

  it('sorts in the order an article goes through the statuses', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');
    const status = screen.getByRole('button', { name: t('shared', 'listSortBy').replace('{{label}}', 'Status') });
    await user.click(status);
    expect(rowIds()).toEqual(['a-done', 'a-new', 'a-wip']);
    await user.click(status);
    expect(rowIds()).toEqual(['a-wip', 'a-new', 'a-done']);
  });

  it('explains every status from a button big enough to hit', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');
    const legend = screen.getByRole('button', { name: t('hitl', 'statusLegend') });
    expect(legend).toHaveClass('h-6', 'w-6');
    await user.click(legend);
    for (const word of ['To do', 'In progress', 'You finished', 'In consensus', 'Published']) {
      expect((await screen.findAllByRole('term')).map((el) => el.textContent)).toContain(word);
    }
  });
});

describe('HITLArticleTable with thousands of articles', () => {
  it('mounts only the rows near the viewport, each with its place in the whole list', async () => {
    articleList.many = 3000;
    scopeIds.current = Array.from({ length: 3000 }, (_, i) => `m${i}`);
    renderTable();
    expect((await screen.findAllByTestId(/-row-m\d+$/)).length).toBeLessThan(60);
    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '3001');
    expect(row('m0')).toHaveAttribute('aria-rowindex', '2');
    // Select all still means all of them.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all articles' }));
    expect(await screen.findByText('3000 selected')).toBeInTheDocument();
  });
});

describe('HITLArticleTable progress states', () => {
  const LOADING = 'hitl-quality_assessment-table-loading';
  const retryName = t('patterns', 'errorTryAgain');
  // A11: the retry refetches ONLY the query that failed.
  it.each([
    ['renders the error state when progress fails', values, valuesRefetch, structureRefetch],
    ['renders the error state when the structure fails', structure, structureRefetch, valuesRefetch],
  ])('%s', async (_name, failing, failedRefetch, otherRefetch) => {
    failing.isError = true;
    renderTable();
    expect(await screen.findByText(t('hitl', 'progressError'))).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: retryName }));
    expect(failedRefetch).toHaveBeenCalledTimes(1);
    expect(otherRefetch).not.toHaveBeenCalled();
  });
  it('keeps the toolbar actions rendered while progress loads', async () => {
    values.isLoading = true;
    renderTable(<button type="button">toolbar-action</button>);
    expect(await screen.findByRole('button', { name: 'toolbar-action' })).toBeInTheDocument();
    expect(screen.getByTestId(LOADING)).toBeInTheDocument();
  });
  it('shows the skeleton while the user lookup is resolving', async () => {
    useAuthMock.mockReturnValue({ user: null, loading: true });
    const view = renderTable();
    expect(screen.getByTestId(LOADING)).toBeInTheDocument();
    expect(screen.queryByText(t('extraction', 'progressUnavailable'))).toBeNull();
    useAuthMock.mockReturnValue(AUTH_USER); // precondition: rows arrive once auth resolves
    view.rerender();
    expect(await openControl('Half done')).toBeInTheDocument();
  });
  it('renders progress unavailable once the lookup resolves with no user', async () => {
    useAuthMock.mockReturnValue({ user: null, loading: false });
    renderTable();
    expect(await screen.findByText(t('extraction', 'progressUnavailable'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: retryName })).toBeNull();
  });
});

describe('HITLArticleTable leading toolbar slot', () => {
  const LEADING = <span data-testid="leading">tool</span>;
  const SEARCH = t('extraction', 'tableSearchPlaceholder');

  it('renders the leading slot in the toolbar row, before search', async () => {
    renderTable(undefined, LEADING);
    await openControl('Half done');

    const toolbar = screen.getByTestId('hitl-quality_assessment-toolbar');
    const leading = within(toolbar).getByTestId('leading');
    const search = within(toolbar).getByPlaceholderText(SEARCH);
    expect(leading.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(leading.parentElement).toHaveClass('md:min-w-80');
    // Search shares the row with the slot: its full-width default is replaced.
    const searchWrapper = search.closest('.group');
    expect(searchWrapper).toHaveClass('flex-1', 'min-w-0', 'w-auto');
    expect(searchWrapper).not.toHaveClass('w-full');
  });

  it('keeps the leading slot beside the toolbar actions while progress loads', async () => {
    values.isLoading = true;
    renderTable(<button type="button">toolbar-action</button>, LEADING);
    expect(screen.getByTestId('hitl-quality_assessment-table-loading')).toBeInTheDocument();
    expect(screen.getByTestId('leading')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'toolbar-action' })).toBeInTheDocument();
  });

  it('keeps the leading slot when progress fails', async () => {
    values.isError = true;
    renderTable(undefined, LEADING);
    expect(await screen.findByText(t('hitl', 'progressError'))).toBeInTheDocument();
    expect(screen.getByTestId('leading')).toBeInTheDocument();
  });

  it('keeps the leading slot when the project has no articles', async () => {
    articleList.empty = true;
    renderTable(undefined, LEADING);
    expect(await screen.findByTestId('hitl-quality_assessment-table-empty')).toBeInTheDocument();
    expect(screen.getByTestId('leading')).toBeInTheDocument();
  });
});

describe('HITLArticleTable selection', () => {
  it('selecting a row shows the selected count and a Run AI action', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');

    const row = screen.getByTestId('hitl-quality_assessment-row-a-wip');
    await user.click(within(row).getByRole('checkbox', { name: 'Select article: Half done' }));

    expect(await screen.findByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run AI' })).toBeInTheDocument();
  });

  it('the header checkbox selects every visible row', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');

    await user.click(screen.getByRole('checkbox', { name: 'Select all articles' }));

    expect(await screen.findByText('3 selected')).toBeInTheDocument();
  });

  it('the header checkbox leaves what was selected under another search selected', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');
    const search = screen.getByPlaceholderText(t('extraction', 'tableSearchPlaceholder'));

    await user.type(search, 'Half');
    await user.click(screen.getByRole('checkbox', { name: 'Select filtered articles' }));
    expect(await screen.findByText('1 selected')).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'Fresh');

    const header = screen.getByRole('checkbox', { name: 'Select filtered articles' });
    expect(header).not.toBeChecked();
    await user.click(header);
    expect(await screen.findByText('2 selected')).toBeInTheDocument();
    await user.click(header);
    expect(await screen.findByText('1 selected')).toBeInTheDocument();
  });

  it('Escape clears the selection', async () => {
    const user = userEvent.setup();
    renderTable();
    await openControl('Half done');

    const row = screen.getByTestId('hitl-quality_assessment-row-a-wip');
    await user.click(within(row).getByRole('checkbox', { name: 'Select article: Half done' }));
    expect(await screen.findByText('1 selected')).toBeInTheDocument();

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByText('1 selected')).toBeNull());
  });

  it('renders the running indicator for a row queued in the active batch', async () => {
    activeBatches.data = [
      {
        id: 'batch-1',
        template_id: 't1',
        state: 'active',
        counts: { total: 1, queued: 0, running: 1, done: 0, done_with_issues: 0, failed: 0 },
      },
    ];
    batchDetail.data = {
      id: 'batch-1',
      state: 'active',
      counts: { total: 1, queued: 0, running: 1, done: 0, done_with_issues: 0, failed: 0 },
      items: [{ article_id: 'a-wip', outcome: 'running' }],
    };
    renderTable();
    await openControl('Half done');

    const row = screen.getByTestId('hitl-quality_assessment-row-a-wip');
    expect(within(row).getByLabelText('AI is running')).toBeInTheDocument();
  });
});

describe('HITLArticleTable scope', () => {
  it('reads the rows once', async () => {
    renderTable();
    await openControl('Half done');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(articleList.reads).toBe(1);
  });

  it('shows a skeleton, not an empty list, while the rows load', async () => {
    articleList.pending = true;
    renderTable();
    expect(await screen.findByTestId('hitl-quality_assessment-table-loading')).toBeInTheDocument();
    expect(screen.queryByText(t('hitl', 'noArticlesTitle'))).toBeNull();
  });

  it('starts ONE batch with every selected article that is still in scope', async () => {
    const user = userEvent.setup();
    const view = renderTable();
    await openControl('Half done');
    await user.click(screen.getByRole('checkbox', { name: 'Select all articles' }));
    scopeIds.current = ['a-wip', 'a-new'];
    await view.queryClient.invalidateQueries();
    await waitFor(() => expect(screen.queryByTestId(`${ROW}a-done`)).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Run AI' }));
    await user.click(await screen.findByRole('button', { name: t('aiBatch', 'confirmRun') }));
    expect(startBatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ article_ids: ['a-new', 'a-wip'] }),
      expect.any(Object),
    );
  });

  it('a selected article that left the scope never reaches the batch bar', async () => {
    const user = userEvent.setup();
    const view = renderTable();
    await openControl('Half done');
    await user.click(within(screen.getByTestId('hitl-quality_assessment-row-a-wip')).getByRole('checkbox', { name: 'Select article: Half done' }));
    await user.click(within(screen.getByTestId('hitl-quality_assessment-row-a-done')).getByRole('checkbox', { name: 'Select article: All done' }));
    expect(await screen.findByText('2 selected')).toBeInTheDocument();
    scopeIds.current = ['a-wip', 'a-new'];
    await view.queryClient.invalidateQueries();
    await waitFor(() => expect(screen.queryByTestId('hitl-quality_assessment-row-a-done')).toBeNull());
    expect(await screen.findByText('1 selected')).toBeInTheDocument();
  });

  it('lists only the articles of the scope', async () => {
    scopeIds.current = ['a-wip', 'a-done'];
    renderTable();
    expect(await openControl('Half done')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open assessment for Fresh article' })).toBeNull();
  });

  it('shows an error with Retry when the rows fail, then the list once they load', async () => {
    articleList.fail = true;
    renderTable();
    const retry = await screen.findByRole('button', { name: t('patterns', 'errorTryAgain') });
    articleList.fail = false;
    await userEvent.click(retry);
    expect(await openControl('Half done')).toBeInTheDocument();
  });

  it('row links carry the effective scope', async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await openControl('Half done'));
    await waitFor(() => expect(screen.getByTestId('probe-pathname')).toHaveTextContent('/open/a-wip'));
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?scope=all');
  });
});
