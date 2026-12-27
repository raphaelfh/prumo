/**
 * The view is what the address says, and opening writes no address.
 * The Analysis view is an Extraction sub-view: ?extractionTab=analysis opens
 * it for the active template inside the scope bar, for a manager and a member.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import {MemoryRouter, useLocation} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

// Envless CI has no VITE_SUPABASE_* — the real client module throws at import.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {
    getUser: async () => ({data: {user: {id: 'user-1'}}, error: null}),
    getSession: async () => ({data: {session: {access_token: 't'}}}),
  }},
}));
vi.mock('@/hooks/hitl/useProjectTemplates', () => ({
  useProjectTemplates: () => ({
    data: [
      {id: 'tpl-a', name: 'A', kind: 'extraction', is_active: true},
      {id: 'tpl-b', name: 'B', kind: 'extraction', is_active: true},
    ],
    isLoading: false,
    error: null,
    isError: false, refetch: vi.fn(),
  }),
  useInvalidateProjectTemplates: () => vi.fn(),
  useGlobalTemplateCatalogue: () => ({data: [], isPending: false}),
}));
vi.mock('@/hooks/extraction/useArticleExtractionValues', () => ({
  useArticleExtractionValues: () => ({valuesByArticle: new Map(), isLoading: false, isError: false, isUnavailable: false, refetch: vi.fn()}),
}));
vi.mock('@/hooks/extraction/useActiveTemplateStructure', () => ({
  useActiveTemplateStructure: () => ({entityTypes: [], isLoading: false, isError: false, error: null, refetch: vi.fn()}),
}));
vi.mock('@/hooks/extraction/useTemplateRepublish', () => ({
  useTemplateConfigCaches: () => ({invalidateAfterImport: vi.fn()}),
}));
const roleState = vi.hoisted(() => ({isManager: true}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({isManager: roleState.isManager, role: 'x', loading: false}),
}));
vi.mock('@/hooks/shared/useScopeSelection', () => ({
  useScopeSelection: () => ({
    status: 'ready', scope: 'all', requested: null, unconfigured: true, count: 3,
    externalSelected: 0, awaitingFullText: 0, setScope: vi.fn(),
  }),
}));
vi.mock('@/hooks/extraction/useExportPreview', () => ({
  useExportPreview: () => ({data: undefined}),
}));
vi.mock('@/components/analysis/AnalysisView', () => ({
  AnalysisView: (props: {templateId: string; scope: string; isManager: boolean; projectId: string}) => (
    <div data-testid="analysis-stub" data-template={props.templateId} data-scope={props.scope}
         data-manager={String(props.isManager)} data-project={props.projectId} />
  ),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'user-1'}, loading: false})}));
vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: vi.fn(() => new Promise(() => {})),
}));
vi.mock('@/components/extraction/ArticleExtractionTable', () => ({
  ArticleExtractionTable: () => <div data-testid="table-stub" />,
}));
vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useLlmEngine: () => ({data: undefined, isPending: true, isError: false, refetch: vi.fn()}),
  useSetMyEngine: () => ({mutate: vi.fn(), isPending: false}),
  useClearMyEngine: () => ({mutate: vi.fn(), isPending: false}),
}));
vi.mock('@/hooks/user/useLlmConnections', () => ({
  useProviders: () => ({data: []}),
  useMyConnections: () => ({data: []}),
}));

import {ExtractionInterface} from '@/components/extraction/ExtractionInterface';

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}

function mount(address = '?extractionTab=analysis') {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/${address}`]}>
        <ExtractionInterface projectId="p1" />
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ExtractionInterface analysis tab', () => {
  it('renders the Analysis view for the active template and the selected scope', async () => {
    roleState.isManager = true;
    mount();
    const view = await screen.findByTestId('analysis-stub');
    expect(view).toHaveAttribute('data-template', 'tpl-a');
    expect(view).toHaveAttribute('data-scope', 'all');
    expect(view).toHaveAttribute('data-project', 'p1');
    expect(view).toHaveAttribute('data-manager', 'true');
  });

  it('passes a member through as not a manager', async () => {
    roleState.isManager = false;
    mount();
    expect(await screen.findByTestId('analysis-stub')).toHaveAttribute('data-manager', 'false');
  });
});

describe('ExtractionInterface address', () => {
  it('opens the Worklist without writing the address: a late write would undo a Back', async () => {
    roleState.isManager = true;
    mount('?tab=extraction');
    expect(await screen.findByTestId('table-stub')).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('?tab=extraction');
    expect(screen.getByTestId('address')).not.toHaveTextContent('extractionTab');
  });

  it('opens the Worklist for a member who follows a link to Configuration', async () => {
    roleState.isManager = false;
    mount('?tab=extraction&extractionTab=configuration');
    expect(await screen.findByTestId('table-stub')).toBeInTheDocument();
  });
});
