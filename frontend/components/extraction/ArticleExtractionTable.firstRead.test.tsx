/**
 * The table asks for a fresh progress read when it mounts. In the app's own client an
 * invalidation replaces a first read under way, so that must not send the first one twice.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {render, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {beforeEach, expect, it, vi} from 'vitest';

import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';

const {getArticleProgress} = vi.hoisted(() => ({getArticleProgress: vi.fn()}));
vi.mock('@/services/articleProgressService', () => ({getArticleProgress}));
vi.mock('@/services/articlesService', () => ({fetchProjectArticles: async () => ({ok: true, data: []})}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'user-1'}, loading: false})}));
vi.mock('@/hooks/extraction/useActiveTemplateStructure', () => ({
  useActiveTemplateStructure: () => ({entityTypes: [], isLoading: false, isError: false, refetch: vi.fn()}),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: null}})}},
}));
vi.mock('@/hooks/extraction/useExtractionBatches', () => ({
  useActiveBatches: () => ({data: undefined}),
  useBatchDetail: () => ({data: undefined}),
  useStartBatch: () => ({mutate: vi.fn(), isPending: false}),
  useCancelBatch: () => ({mutate: vi.fn(), isPending: false}),
  useResumeBatch: () => ({mutate: vi.fn(), isPending: false}),
}));
vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useLlmEngine: () => ({data: undefined, isLoading: false, isError: false}),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));

import {ArticleExtractionTable} from './ArticleExtractionTable';

beforeEach(() => {
  getArticleProgress.mockReset().mockResolvedValue({articles: []});
});

it('reads the progress once on a first visit, and again when it comes back', async () => {
  const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
  const mount = () =>
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ArticleExtractionTable projectId="p1" templateId="t1" scope="all" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  const first = mount();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(getArticleProgress).toHaveBeenCalledTimes(1);

  first.unmount();
  mount();
  await waitFor(() => expect(getArticleProgress).toHaveBeenCalledTimes(2));
});
