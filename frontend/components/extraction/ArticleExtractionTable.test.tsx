/**
 * ArticleExtractionTable lists the articles of its `scope` through the one
 * scoped loader (`useProjectArticlesQuery`): rows from `fetchProjectArticles`,
 * ids from the scope read. Mounting reads each once, never in a loop.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { scopeIds, loadSpy, useAuthMock, structure, values, structureRefetch, valuesRefetch } = vi.hoisted(() => ({
  scopeIds: { current: ['a1', 'a2'] as string[] }, loadSpy: vi.fn(), useAuthMock: vi.fn(), structureRefetch: vi.fn(), valuesRefetch: vi.fn(),
  structure: { isLoading: true, isError: false }, values: { isLoading: false, isError: false },
}));
const AUTH_USER = { user: { id: 'user-1' }, loading: false };

vi.mock('@/lib/copy', () => ({
  t: (_ns: string, key: string) => key,
}));

vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: (...args: unknown[]) => loadSpy(...args),
}));
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: async (_p: string, scope: string) => ({
    ok: true,
    data: { scope, ids: scopeIds.current, count: scopeIds.current.length, screening: 'configured', awaiting_full_text: 0 },
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => useAuthMock() }));

// Keep entity-types "loading" so the component stays in its skeleton branch:
// the load effect still runs, we just avoid rendering the full table. The
// mock also keeps the import chain away from the supabase client, which
// crashes in CI where no VITE_SUPABASE_URL env exists.
vi.mock('@/hooks/extraction/useActiveTemplateStructure', () => ({
  useActiveTemplateStructure: () => ({ entityTypes: [], error: null, refetch: structureRefetch, ...structure }),
}));
vi.mock('@/hooks/extraction/useArticleExtractionValues', () => ({
  useArticleExtractionValues: () => ({ valuesByArticle: new Map(), isUnavailable: false, refetch: valuesRefetch, ...values }),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));

const startBatchMutate = vi.fn();
vi.mock('@/hooks/extraction/useExtractionBatches', () => ({
  useActiveBatches: () => ({ data: undefined }),
  useBatchDetail: () => ({ data: undefined }),
  useStartBatch: () => ({ mutate: startBatchMutate, isPending: false }),
  useCancelBatch: () => ({ mutate: vi.fn(), isPending: false }),
  useResumeBatch: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useLlmEngine: () => ({ data: undefined, isLoading: false, isError: false }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({ role: 'manager', isManager: true, loading: false }),
}));

import { ArticleExtractionTable } from '@/components/extraction/ArticleExtractionTable';

function LocationProbe() {
  return <div data-testid="probe">{useLocation().pathname + useLocation().search}</div>;
}

function renderTable(toolbarActions?: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><LocationProbe /><ArticleExtractionTable projectId="p1" templateId="t1" scope="all" toolbarActions={toolbarActions} /></MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(ui());
  return { queryClient, rerender: () => view.rerender(ui()) };
}

beforeEach(() => {
  vi.clearAllMocks();
  scopeIds.current = ['a1', 'a2'];
  structure.isLoading = true;
  useAuthMock.mockReturnValue(AUTH_USER); structure.isError = false; Object.assign(values, { isLoading: false, isError: false });
  loadSpy.mockResolvedValue({
    ok: true,
    data: [
      {
        id: 'a1',
        title: 'Article One',
        authors: ['Doe'],
        publication_year: 2020,
        created_at: '2020-01-01T00:00:00Z',
      },
    ],
  });
});

describe('ArticleExtractionTable → initial load', () => {
  it('loads articles once and does not loop the fetch', async () => {
    renderTable();

    // Give the mount → auth → load chain time to settle, and give any
    // runaway effect loop ample room to fire repeatedly.
    await new Promise((resolve) => setTimeout(resolve, 200));

    // With the bug this is dozens/hundreds of calls; fixed it is exactly one.
    expect(loadSpy.mock.calls.length).toBeLessThanOrEqual(2);
    expect(loadSpy).toHaveBeenCalledWith('p1');
  });
});

describe('ArticleExtractionTable → rows', () => {
  it('opens a row through a stretched button, never a role="button" row around other controls', async () => {
    structure.isLoading = false;
    renderTable();

    // `t` is mocked to echo the key, so the control's name is the key itself.
    const control = await screen.findByRole('button', { name: 'tableOpenRowAria' });
    const row = screen.getByTestId('extraction-row-a1');

    expect(row).not.toHaveAttribute('role', 'button');
    expect(row).not.toHaveAttribute('tabindex');
    expect(control.parentElement?.closest('button, [role="button"]')).toBeNull();
    for (const nested of within(row).getAllByRole('checkbox')) {
      expect(nested.parentElement?.closest('button, [role="button"]')).toBeNull();
    }
    expect(within(row).getByRole('button', { name: 'tableStart' })).toBeInTheDocument();
  });
});

describe('ArticleExtractionTable → progress states', () => {
  beforeEach(() => { structure.isLoading = false; });
  // A11: the retry refetches ONLY the query that failed.
  it.each([
    ['renders the error state when progress fails', values, valuesRefetch, structureRefetch],
    ['renders the error state when the structure fails', structure, structureRefetch, valuesRefetch],
  ])('%s', async (_name, failing, failedRefetch, otherRefetch) => {
    failing.isError = true;
    renderTable();
    expect(await screen.findByText('errorLoadProgress')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'errorTryAgain' }));
    expect(failedRefetch).toHaveBeenCalledTimes(1);
    expect(otherRefetch).not.toHaveBeenCalled();
  });
  it('keeps the toolbar actions rendered while progress loads', async () => {
    values.isLoading = true;
    renderTable(<button type="button">toolbar-action</button>);
    expect(await screen.findByRole('button', { name: 'toolbar-action' })).toBeInTheDocument();
    expect(screen.getByTestId('extraction-table-loading')).toBeInTheDocument();
  });
  it('shows the skeleton while the user lookup is resolving', async () => {
    useAuthMock.mockReturnValue({ user: null, loading: true });
    const view = renderTable();
    expect(screen.getByTestId('extraction-table-loading')).toBeInTheDocument();
    expect(screen.queryByText('progressUnavailable')).toBeNull();
    // Precondition: the same mount renders the table once auth resolves, so the skeleton was auth's.
    useAuthMock.mockReturnValue(AUTH_USER);
    view.rerender();
    await waitFor(() => expect(screen.queryByTestId('extraction-table-loading')).toBeNull());
  });
  it('renders progress unavailable once the lookup resolves with no user', async () => {
    useAuthMock.mockReturnValue({ user: null, loading: false });
    renderTable();
    expect(await screen.findByText('progressUnavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'errorTryAgain' })).toBeNull();
  });
});

describe('ArticleExtractionTable → batch AI run', () => {
  beforeEach(() => {
    structure.isLoading = false;
    loadSpy.mockResolvedValue({
      ok: true,
      data: [
        { id: 'a1', title: 'Article One', authors: ['Doe'], publication_year: 2020, created_at: '2020-01-01T00:00:00Z' },
        { id: 'a2', title: 'Article Two', authors: ['Roe'], publication_year: 2021, created_at: '2021-01-01T00:00:00Z' },
      ],
    });
  });

  it('selecting rows shows the shared Run AI button and no Actions menu', async () => {
    const user = userEvent.setup();
    renderTable();
    const row = await screen.findByTestId('extraction-row-a1');
    await user.click(within(row).getByRole('checkbox', { name: 'tableSelectArticleAria' }));

    expect(await screen.findByRole('button', { name: 'runAI' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'tableActions' })).toBeNull();
  });

  it('confirming the dialog starts ONE batch with every selected article id', async () => {
    const user = userEvent.setup();
    renderTable();
    const row1 = await screen.findByTestId('extraction-row-a1');
    const row2 = await screen.findByTestId('extraction-row-a2');
    await user.click(within(row1).getByRole('checkbox', { name: 'tableSelectArticleAria' }));
    await user.click(within(row2).getByRole('checkbox', { name: 'tableSelectArticleAria' }));

    await user.click(await screen.findByRole('button', { name: 'runAI' }));
    await user.click(await screen.findByRole('button', { name: 'confirmRun' }));

    expect(startBatchMutate).toHaveBeenCalledTimes(1);
    expect(startBatchMutate).toHaveBeenCalledWith(
      expect.objectContaining({ article_ids: ['a1', 'a2'] }),
      expect.any(Object),
    );
  });
});

describe('ArticleExtractionTable → scope', () => {
  const row = (id: string) => ({ id, title: `Article ${id}`, authors: [], publication_year: 2020, created_at: '2020-01-01T00:00:00Z' });

  it('lists only the reports of the scope, so the eight-report project shows its two inclusions', async () => {
    structure.isLoading = false;
    loadSpy.mockResolvedValue({ ok: true, data: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map(row) });
    scopeIds.current = ['a1', 'a2'];
    renderTable();
    expect(await screen.findByTestId('extraction-row-a1')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-row-a2')).toBeInTheDocument();
    expect(screen.queryByTestId('extraction-row-a3')).toBeNull();
  });

  it('shows a skeleton, not an empty list, while the rows load', async () => {
    structure.isLoading = false;
    loadSpy.mockReturnValue(new Promise(() => {}));
    renderTable();
    expect(await screen.findByTestId('extraction-table-loading')).toBeInTheDocument();
  });

  it('a failed read shows the error with Retry, and Retry reads again', async () => {
    structure.isLoading = false;
    loadSpy.mockResolvedValueOnce({ ok: false, error: new Error('down') });
    renderTable();
    await userEvent.click(await screen.findByRole('button', { name: 'listTryAgain' }));
    expect(loadSpy).toHaveBeenCalledTimes(2);
  });

  it('row navigation carries the effective scope to the run screen', async () => {
    structure.isLoading = false;
    loadSpy.mockResolvedValue({ ok: true, data: [row('a1')] });
    scopeIds.current = ['a1'];
    renderTable();
    const control = await screen.findByRole('button', { name: 'tableOpenRowAria' });
    await userEvent.click(control);
    expect(screen.getByTestId('probe')).toHaveTextContent('/projects/p1/extraction/a1?scope=all');
  });
});

describe('ArticleExtractionTable → batch selection', () => {
  it('a selected article that left the scope never reaches Run AI', async () => {
    structure.isLoading = false;
    loadSpy.mockResolvedValue({ ok: true, data: ['a1', 'a2'].map((id) => ({ id, title: id, authors: [], publication_year: 2020, created_at: '2020-01-01T00:00:00Z' })) });
    const user = userEvent.setup();
    const view = renderTable();
    const row1 = await screen.findByTestId('extraction-row-a1');
    const row2 = await screen.findByTestId('extraction-row-a2');
    await user.click(within(row1).getByRole('checkbox', { name: 'tableSelectArticleAria' }));
    await user.click(within(row2).getByRole('checkbox', { name: 'tableSelectArticleAria' }));
    // a2 leaves the scope (another reviewer reopened its inclusion), the table refetches.
    scopeIds.current = ['a1'];
    await view.queryClient.invalidateQueries();
    await waitFor(() => expect(screen.queryByTestId('extraction-row-a2')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'runAI' }));
    await user.click(await screen.findByRole('button', { name: 'confirmRun' }));
    expect(startBatchMutate).toHaveBeenCalledWith(expect.objectContaining({ article_ids: ['a1'] }), expect.any(Object));
  });
});
