import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

const fetchArticleScope = vi.fn();
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: (...args: unknown[]) => fetchArticleScope(...args),
}));

import {OpenIncludedReportsLink} from '@/components/screening/ScreeningToolbarActions';
import {t} from '@/lib/copy';

const ok = (ids: string[], screening = 'configured') => ({
  ok: true,
  data: {scope: 'included', ids, count: ids.length, screening, awaiting_full_text: 0},
});

function renderLink() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OpenIncludedReportsLink projectId="p1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OpenIncludedReportsLink', () => {
  it('links to Extraction with the included scope when at least one report is included', async () => {
    fetchArticleScope.mockResolvedValue(ok(['a1']));
    renderLink();
    expect(await screen.findByRole('link', {name: t('scope', 'openIncluded')})).toHaveAttribute(
      'href',
      '/projects/p1?tab=extraction&scope=included',
    );
  });

  it.each([
    ['none included', ok([])],
    ['screening unconfigured', ok([], 'unconfigured')],
    ['a failed read', {ok: false, error: new Error('x')}],
  ])('renders nothing for %s', async (_name, result) => {
    fetchArticleScope.mockResolvedValue(result);
    const {container} = renderLink();
    await waitFor(() => expect(fetchArticleScope).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing while loading', () => {
    fetchArticleScope.mockReturnValue(new Promise(() => {}));
    expect(renderLink().container).toBeEmptyDOMElement();
  });
});
