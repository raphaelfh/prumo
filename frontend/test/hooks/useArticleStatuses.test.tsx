/**
 * The list and the dashboard ask for fresh progress when they mount. In the app's own client an
 * invalidation replaces a first read under way, so that must not send the first one twice.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {renderHook, waitFor} from '@testing-library/react';
import {expect, it, vi} from 'vitest';

import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';

const {getArticleProgress} = vi.hoisted(() => ({getArticleProgress: vi.fn(async () => ({articles: []}))}));
vi.mock('@/services/articleProgressService', () => ({getArticleProgress}));
vi.mock('@/services/articlesService', () => ({fetchProjectArticles: async () => ({ok: true, data: []})}));
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'user-1'}, loading: false})}));
vi.mock('@/hooks/extraction/useActiveTemplateStructure', () => ({
  useActiveTemplateStructure: () => ({entityTypes: [], isLoading: false, isError: false, refetch: vi.fn()}),
}));
vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getUser: vi.fn()}}}));

import {useArticleStatuses} from '@/hooks/hitl/useArticleStatuses';

it('reads the progress once on a first visit, and again when it comes back', async () => {
  const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
  const mount = () =>
    renderHook(() => useArticleStatuses({kind: 'extraction', projectId: 'p1', templateId: 't1', scope: 'all', canAnswer: true}), {
      wrapper: ({children}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });

  const first = mount();
  await waitFor(() => expect(first.result.current.state).toBe('ready'));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(getArticleProgress).toHaveBeenCalledTimes(1);

  first.unmount();
  mount();
  await waitFor(() => expect(getArticleProgress).toHaveBeenCalledTimes(2));
});
