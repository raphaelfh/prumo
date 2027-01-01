import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {TooltipProvider} from '@/components/ui/tooltip';
import {t} from '@/lib/copy';
import {zoteroImportFrom} from '@/lib/zoteroLinks';

vi.mock('@/services/llmConnectionsService', () => ({
  fetchMyConnections: vi.fn(),
  fetchProviders: vi.fn(),
  fetchProjectConnections: vi.fn(),
  createMyConnection: vi.fn(),
  deleteMyConnection: vi.fn(),
  verifyMyConnection: vi.fn(),
}));
vi.mock('@/services/zoteroImportService', () => ({
  loadZoteroIntegration: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({isPending: false, isError: false, isSuccess: true, data: [], refetch: vi.fn()}),
}));
vi.mock('@/services/personalAccessTokenService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/personalAccessTokenService')>()),
  fetchMyTokens: vi.fn(),
  createMyToken: vi.fn(),
  revokeMyToken: vi.fn(),
}));
vi.mock('@/services/oauthConnectionsService', () => ({
  fetchMyConnections: vi.fn(),
  revokeMyConnection: vi.fn(),
}));

import * as svc from '@/services/llmConnectionsService';
import * as patSvc from '@/services/personalAccessTokenService';
import * as oauthSvc from '@/services/oauthConnectionsService';
import {IntegrationsSection} from '@/components/user/IntegrationsSection';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: []});
  vi.mocked(svc.fetchProviders).mockResolvedValue({ok: true, data: []});
  vi.mocked(patSvc.fetchMyTokens).mockResolvedValue({ok: true, data: []});
  vi.mocked(oauthSvc.fetchMyConnections).mockResolvedValue({ok: true, data: []});
});

function renderSection(state?: unknown) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{pathname: '/settings', search: '?tab=integrations', state}]}>
        <TooltipProvider><IntegrationsSection /></TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('IntegrationsSection', () => {
  it('puts Zotero first, with the way back, for who came from an import', async () => {
    renderSection(zoteroImportFrom({pathname: '/projects/p1', search: '?tab=articles'}));
    expect(screen.getAllByRole('heading', {level: 2})[0]).toHaveTextContent('Zotero');
    expect(screen.getAllByRole('heading', {level: 2})).toHaveLength(5);
    expect(await screen.findByRole('link', {name: 'Back to the project'})).toHaveAttribute('href', '/projects/p1?tab=articles');
  });

  it('renders one SettingsPage whose body holds exactly the five groups', () => {
    const {container} = renderSection();
    expect(container.firstElementChild).toHaveClass('max-w-3xl');
    const body = container.querySelector('[class~="@container/settings"]');
    expect(body).not.toBeNull();
    const groups = Array.from(body!.children);
    expect(groups).toHaveLength(5);
    groups.forEach((g) => expect(g).toHaveClass('border-t'));
    expect(within(groups[0] as HTMLElement).getByRole('heading', {level: 2, name: t('llmConnections', 'integrationsTitle')})).toBeInTheDocument();
    expect(within(groups[1] as HTMLElement).getByRole('heading', {level: 2, name: t('user', 'integrationsZoteroTitle')})).toBeInTheDocument();
    expect(within(groups[2] as HTMLElement).getByRole('heading', {level: 2, name: t('personalAccessTokens', 'groupTitle')})).toBeInTheDocument();
    expect(within(groups[3] as HTMLElement).getByRole('heading', {level: 2, name: t('connectedApps', 'groupTitle')})).toBeInTheDocument();
    expect(within(groups[4] as HTMLElement).getByRole('heading', {level: 2, name: t('personalAccessTokens', 'connectTitle')})).toBeInTheDocument();
    expect(container.querySelector('.space-y-8')).toBeNull();
    expect(screen.getAllByRole('heading', {level: 2})).toHaveLength(5);
    expect(screen.getByText(t('user', 'tabIntegrationsDesc')).tagName).toBe('P');
  });
});
