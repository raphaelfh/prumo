import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({ids: {included: ['a1', 'a2'], all: ['a1', 'a2', 'a3']} as Record<string, string[]>}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));
vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: async () => ({
    ok: true,
    data: ['a1', 'a2', 'a3'].map((id) => ({id, title: id, authors: [], publication_year: 2020, created_at: '2020-01-01'})),
  }),
}));
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: async (_p: string, scope: string) => ({
    ok: true,
    data: {scope, ids: h.ids[scope], count: h.ids[scope].length, screening: 'configured', awaiting_full_text: 0},
  }),
}));

import {ScopedView} from '@/components/scope/ScopedView';
import {useProjectArticlesQuery} from '@/hooks/shared/useProjectArticlesQuery';
import {useScopeSelection} from '@/hooks/shared/useScopeSelection';
import {screeningKeys} from '@/lib/query-keys/screening';
import {t} from '@/lib/copy';
import type {ListScope} from '@/lib/scope';

function Names({scope}: {scope: ListScope}) {
  const q = useProjectArticlesQuery('p1', scope);
  return <ul>{q.data?.map((a) => <li key={a.id}>{a.id}</li>)}</ul>;
}

function Harness() {
  const selection = useScopeSelection('p1');
  return <ScopedView projectId="p1" selection={selection}>{(scope) => <Names scope={scope} />}</ScopedView>;
}

const ids = () => screen.queryAllByRole('listitem').map((li) => li.textContent);

describe('ScopedView reopen', () => {
  beforeEach(() => {
    h.ids.included = ['a1', 'a2'];
  });

  it('reopening an inclusion changes the list and All articles still reaches the report', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter><Harness /></MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(ids()).toEqual(['a1', 'a2']));
    h.ids.included = ['a1'];
    await client.invalidateQueries({queryKey: screeningKeys.project('p1')});
    await waitFor(() => expect(ids()).toEqual(['a1']));
    await userEvent.click(screen.getByRole('radio', {name: t('scope', 'all')}));
    await waitFor(() => expect(ids()).toEqual(['a1', 'a2', 'a3']));
  });
});
