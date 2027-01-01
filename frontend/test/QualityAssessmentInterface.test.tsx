import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['article-1', 'article-2']));

import { QualityAssessmentInterface } from '@/components/quality/QualityAssessmentInterface';
import { t } from '@/lib/copy';

const PROBAST_GLOBAL = {
  id: 'tpl-probast-global',
  name: 'PROBAST',
  description: 'Risk of bias',
  framework: 'CUSTOM',
  version: '1.0.0',
  kind: 'quality_assessment',
};

const PROBAST_PROJECT = {
  id: 'tpl-probast-project',
  project_id: 'p1',
  global_template_id: 'tpl-probast-global',
  name: 'PROBAST',
  description: 'Risk of bias',
  framework: 'CUSTOM',
  version: '1.0.0',
  kind: 'quality_assessment',
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  created_by: 'user-1',
};

const ARTICLE_1 = {
  id: 'article-1',
  title: 'A predictive model for X',
  authors: ['Doe', 'Roe'],
  publication_year: 2024,
  created_at: '2026-01-01T00:00:00Z',
};

// Per test: how the project's tools are read.
const templates = vi.hoisted(() => ({ read: async (): Promise<unknown[]> => [] }));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({ role: 'reviewer', isManager: false, loading: false, reload: vi.fn() }),
}));

// Per-test PostgREST answers: `rows` overrides a table's rows, `errors` makes
// a table's read fail. Reset before every test.
const db = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  errors: {} as Record<string, { message: string }>,
}));

const session = vi.hoisted(() => ({
  user: { id: 'user-1' } as { id: string } | null,
  loading: false,
}));

// The per-article progress read is mocked at the hook boundary. The real shared
// gate (useCallerArticleProgress) runs on top of it, fed by the useAuth mock.
const progress = vi.hoisted(() => ({
  valuesByArticle: new Map<string, unknown>(),
  isLoading: false,
  isError: false,
  isUnavailable: false,
  refetch: vi.fn(),
}));

vi.mock('@/hooks/extraction/useArticleExtractionValues', () => ({
  useArticleExtractionValues: () => ({ ...progress }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: session.user, loading: session.loading }),
}));

// The worklist toolbar mounts the engine gear (spec §5); its hooks are stubbed
// so this test stays about the mount point, not the engine read.
const ENGINE_READ = {
  default: {
    provider: 'openai',
    model: 'gpt-4o-mini',
    mode: 'fast',
    source: 'project',
    retired: false,
    user_choice_allowed: true,
  },
  effective: {
    provider: 'openai',
    model: 'gpt-4o-mini',
    mode: 'fast',
    source: 'project',
    retired: false,
    connection_id: null,
    connection_label: null,
  },
  source: 'project',
  catalog: [
    {
      provider: 'openai',
      model: 'gpt-4o-mini',
      canonical: 'openai:gpt-4o-mini',
      label: 'GPT-4o mini',
      best_for: 'b',
      context_window: 1000,
      cost_tier: '$',
    },
  ],
  availability: { openai: 'global' },
};

vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useLlmEngine: () => ({ data: ENGINE_READ, isPending: false, isError: false, refetch: vi.fn() }),
  useSetMyEngine: () => ({ mutate: vi.fn(), isPending: false }),
  useClearMyEngine: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/user/useLlmConnections', () => ({
  useProviders: () => ({ data: [] }),
  useMyConnections: () => ({ data: [] }),
}));

vi.mock('@/integrations/api', () => ({
  apiClient: vi.fn(async (path: string) => {
    // B-3a: the worklist reads the ACTIVE snapshot from the typed endpoint;
    // an error here gates the table behind a placeholder, so the mock must
    // answer with a minimal tree.
    if (path.includes('/active-version')) {
      return { version_id: 'v1', version: 1, entity_types: [] };
    }
    if (path === '/api/v1/projects/p1/templates?kind=quality_assessment') {
      return templates.read();
    }
    if (path === '/api/v1/templates/global?kind=quality_assessment') {
      return [PROBAST_GLOBAL];
    }
    return { project_template_id: 'tpl-probast-project' };
  }),
}));

vi.mock('@/integrations/supabase/client', () => {
  function makeBuilder(rows: unknown, error: { message: string } | null = null) {
    const result = { data: error ? null : rows, error, count: null };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      in: () => b,
      order: () => b,
      range: () => b,
      then: (cb: (r: typeof result) => unknown) => Promise.resolve(cb(result)),
    };
    return b;
  }

  // Resolved per call: vi.mock is hoisted above the fixture constants.
  const defaultRows = (table: string): unknown[] =>
    ({
      articles: [ARTICLE_1],
    })[table] ?? [];

  return {
    supabase: {
      auth: {
        getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }),
      },
      from: (table: string) => {
        if (db.errors[table]) return makeBuilder(null, db.errors[table]);
        return makeBuilder(db.rows[table] ?? defaultRows(table));
      },
    },
  };
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="probe-pathname">{loc.pathname}</div>;
}

function renderInterface(entry = '/projects/p1') {
  // HITLArticleTable now uses TanStack Query (useTemplateEntityTypes /
  // useArticleExtractionValues), so the tree needs a QueryClientProvider.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="/projects/:projectId"
            element={<QualityAssessmentInterface projectId="p1" />}
          />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

beforeEach(() => {
  templates.read = async () => [PROBAST_PROJECT];
  db.rows = {};
  db.errors = {};
  session.user = { id: 'user-1' };
  session.loading = false;
  progress.valuesByArticle = new Map();
  progress.isLoading = false;
  progress.isError = false;
  progress.isUnavailable = false;
  progress.refetch = vi.fn();
});

describe('QualityAssessmentInterface', () => {
  it('renders the assessment table with the active QA template', async () => {
    renderInterface();

    await waitFor(() =>
      expect(
        screen.getByTestId('hitl-quality_assessment-active-template-bar'),
      ).toBeInTheDocument(),
    );

    expect(
      screen.getByTestId('hitl-quality_assessment-active-template-name'),
    ).toHaveTextContent('PROBAST');
    expect(
      await screen.findByText(/A predictive model for X/),
    ).toBeInTheDocument();
  });

  it('places the active tool in the article table toolbar, left of search', async () => {
    renderInterface();
    await screen.findByText(/A predictive model for X/); // past the loading skeleton

    const toolbar = screen.getByTestId('hitl-quality_assessment-toolbar');
    const bar = within(toolbar).getByTestId('hitl-quality_assessment-active-template-bar');
    const search = within(toolbar).getByPlaceholderText(t('extraction', 'tableSearchPlaceholderShortcut'));
    expect(bar.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Exactly one control: the old card row above the table is gone.
    expect(screen.getAllByTestId('hitl-quality_assessment-active-template-bar')).toHaveLength(1);
  });

  it('navigates to the QA fullscreen route when the row Action button is clicked', async () => {
    const user = userEvent.setup();
    renderInterface();

    const actionButton = await screen.findByTestId(
      'hitl-quality_assessment-row-action-article-1',
    );
    await user.click(actionButton);

    await waitFor(() =>
      expect(screen.getByTestId('probe-pathname')).toHaveTextContent(
        '/projects/p1/articles/article-1/quality-assessment/tpl-probast-project',
      ),
    );
  });

  it('offers the export dialog from the article-table toolbar', async () => {
    const user = userEvent.setup();
    renderInterface();

    // The button lives in HITLArticleTable's toolbar via `toolbarActions` —
    // the same slot and placement the extraction table uses. Wait for the rows:
    // the loading skeleton renders the toolbar too, then unmounts (R19).
    await screen.findByText(/A predictive model for X/);
    const exportButton = await screen.findByTestId('qa-export-button');
    await waitFor(() => expect(exportButton).toBeEnabled());
    await user.click(exportButton);

    expect(
      await screen.findByRole('dialog', { name: /Export to Excel/i }),
    ).toBeInTheDocument();
  });

  it('mounts the engine gear on the QA worklist with the effective engine in its tooltip', async () => {
    const user = userEvent.setup();
    renderInterface();

    await screen.findByText(/A predictive model for X/); // past the loading skeleton's toolbar (R19)
    const gear = await screen.findByTestId('engine-gear');
    await user.hover(gear);
    expect(
      (await screen.findAllByText(/Your engine for new runs: GPT-4o mini/)).length,
    ).toBeGreaterThan(0);
  });
});

describe('QualityAssessmentInterface tabs', () => {
  const at = (tab: string) => `/projects/p1?qaTab=${tab}`;
  const OTHERS = 'The project manager has not chosen a tool yet.';
  const TABS = ['assessment', 'dashboard', 'summary'];

  it('names the tool on the dashboard and counts the articles of the scope', async () => {
    db.rows.articles = [ARTICLE_1, { ...ARTICLE_1, id: 'article-2' }, { ...ARTICLE_1, id: 'article-3' }];
    progress.valuesByArticle = new Map([
      ['article-1', { stage: 'finalized', finished_by_caller: false, ready_to_compare: null, others: null, instances: [], values: [] }],
    ]);
    renderInterface(at('dashboard'));
    // The scope answers article-1 and article-2; article-3 is outside it.
    expect(await screen.findByText('50% of the articles')).toBeInTheDocument();
    expect(screen.getByTestId('hitl-quality_assessment-active-template-name')).toHaveTextContent('PROBAST');
  });

  it.each(TABS)('shows the one "no tool" state (%s)', async (tab) => {
    templates.read = async () => [];
    renderInterface(at(tab));
    expect(await screen.findByText(OTHERS)).toBeInTheDocument();
  });

  it.each(TABS)('shows an error with Retry, never "no tool", when the tools could not be read (%s)', async (tab) => {
    templates.read = async () => { throw new Error('down'); };
    renderInterface(at(tab));
    const retry = await screen.findByRole('button', { name: /try again/i });
    expect(screen.queryByText(OTHERS)).toBeNull();
    templates.read = async () => [PROBAST_PROJECT];
    await userEvent.click(retry);
    expect(await screen.findByTestId('hitl-quality_assessment-active-template-bar')).toBeInTheDocument();
  });

  it.each(TABS)('shows a skeleton while the tools are read (%s)', async (tab) => {
    templates.read = () => new Promise(() => {});
    renderInterface(at(tab));
    expect(await screen.findByTestId('qa-tools-loading')).toBeInTheDocument();
    expect(screen.queryByText(OTHERS)).toBeNull();
  });

  it('opens the list for a colleague who follows a link to Configuration', async () => {
    renderInterface(at('configuration'));
    expect(await screen.findByText(/A predictive model for X/)).toBeInTheDocument();
    expect(screen.queryByTestId('hitl-quality_assessment-configuration')).toBeNull();
  });
});
