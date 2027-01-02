/**
 * A removed duplicate is no article of the review: the list, its count and what it exports leave it out,
 * as the Overview does, until the filter shows it.
 */
import {describe, expect, it, vi} from 'vitest';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';

import {ArticlesList} from '@/components/articles/ArticlesList';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import type {Article} from '@/types/article';

vi.mock('@/components/articles/ArticleScreeningChip', () => ({ArticleScreeningChip: () => null}));
vi.mock('@/integrations/supabase/client', () => ({supabase: {}}));
vi.mock('@/services/articlesService', () => ({
  fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: [] as string[]})),
  fetchArticlePdfSignedUrl: vi.fn(),
}));
vi.mock('@/services/externalSelectionService', () => ({
  fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));
vi.mock('@/services/screeningService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchRecordSources: vi.fn(async () => ({ok: true, data: {sources: []}})),
}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => ({data: {id: 'z1'}})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));

const article = (id: string, title: string): Article => ({id, title, project_id: 'p1'}) as Article;
const ARTICLES = [article('a1', 'Kept'), article('a2', 'Other'), article('a3', 'Copy')];

function renderList(removedDuplicateIds: string[] | null) {
  render(
    <MemoryRouter>
      <ArticlesList
        articles={ARTICLES}
        removedDuplicateIds={removedDuplicateIds}
        projectId="p1"
        onOpenImport={vi.fn()}
        onOpenAddArticle={vi.fn()}
        onArticlesChange={vi.fn()}
        onArticleClick={vi.fn()}
      />
    </MemoryRouter>,
    {wrapper: createQueryWrapper().wrapper},
  );
  return userEvent.setup();
}

const exportCount = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', {name: 'Export'}));
  return within(await screen.findByRole('dialog')).getByText(/^Current list/).textContent;
};

/** Changes whether the list shows them, from what the filter says now. */
const toggleRemoved = async (user: ReturnType<typeof userEvent.setup>, now: string) => {
  await user.click(screen.getByRole('button', {name: 'Filter'}));
  const field = within(await screen.findByRole('dialog')).getByLabelText('Removed duplicates');
  expect(field).toHaveTextContent(now);
  await user.click(field);
  await user.click(await screen.findByRole('checkbox', {name: /Show in the list/}));
  await user.keyboard('{Escape}{Escape}');
};

describe('ArticlesList and the removed duplicates', () => {
  it('leaves them out of the rows, the count and the export', async () => {
    const user = renderList(['a3']);

    expect(screen.queryByText('Copy')).toBeNull();
    expect(screen.getByText('2 of 2 articles')).toBeInTheDocument();
    expect(await exportCount(user)).toContain('2');
  });

  it('shows and exports them once the filter says so', async () => {
    const user = renderList(['a3']);
    await toggleRemoved(user, 'Left out');

    expect(screen.getByText('Copy')).toBeInTheDocument();
    expect(screen.getByText('3 of 3 articles')).toBeInTheDocument();
    expect(await exportCount(user)).toContain('3');
  });

  it('one that was selected is selected no more once the list leaves it out', async () => {
    const user = renderList(['a3']);
    await toggleRemoved(user, 'Left out');
    await user.click(screen.getByRole('checkbox', {name: 'Select Copy'}));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await toggleRemoved(user, 'Show');

    expect(screen.queryByText('1 selected')).toBeNull();
    expect(screen.getByText('2 of 2 articles')).toBeInTheDocument();
    expect(await exportCount(user)).toContain('2');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('radio', {name: /^Current list/})).toBeChecked();
    expect(dialog.getByText(/^Selected.*\(0/)).toBeInTheDocument();
  });

  it('offers no such filter when there are none', async () => {
    const user = renderList([]);
    await user.click(screen.getByRole('button', {name: 'Filter'}));
    expect(within(await screen.findByRole('dialog')).queryByLabelText('Removed duplicates')).toBeNull();
  });

  it('lists all and says why when it does not know them', () => {
    renderList(null);
    expect(screen.getByText('3 of 3 articles')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The removed duplicates could not be read');
  });
});
