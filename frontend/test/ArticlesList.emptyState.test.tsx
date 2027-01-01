/**
 * The empty project: Import references (the same menu as the toolbar), Add
 * manually, and a way to plan eligibility first.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ArticlesList} from '@/components/articles/ArticlesList';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import type {Article} from '@/types/article';

vi.mock('@/components/articles/ArticleScreeningChip', () => ({ArticleScreeningChip: () => null}));
vi.mock('@/integrations/supabase/client', () => ({supabase: {}}));
vi.mock('@/services/articlesService', () => ({
  fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: [] as string[]})),
  fetchArticlePdfSignedUrl: vi.fn(),
}));

const zotero = vi.hoisted(() => ({data: {id: 'z1'} as {id: string} | null}));
vi.mock('@/services/externalSelectionService', () => ({
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));

vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => zotero}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));

const ARTICLE = {id: 'a1', title: 'First', project_id: 'p1'} as Article;

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}{location.search}</div>;
}

function renderList(articles: Article[]) {
  const handlers = {
    onOpenImport: vi.fn(),
    onOpenAddArticle: vi.fn(),
    onArticlesChange: vi.fn(),
    onArticleClick: vi.fn(),
  };
  const view = render(
    <MemoryRouter initialEntries={['/projects/p1?tab=articles']}>
      <ArticlesList articles={articles} projectId="p1" {...handlers}/>
      <Where/>
    </MemoryRouter>,
    {wrapper: createQueryWrapper().wrapper},
  );
  return {...handlers, ...view};
}

beforeEach(() => {
  zotero.data = {id: 'z1'};
});

describe('ArticlesList empty project', () => {
  it('offers Import references, Add manually and Plan eligibility first', async () => {
    const {onOpenAddArticle} = renderList([]);

    expect(screen.getByRole('button', {name: 'Import references'})).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));
    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', {name: 'Plan eligibility first'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
  });

  it('the empty state and the toolbar open the same three import methods', async () => {
    const user = userEvent.setup();
    const first = renderList([]);
    await user.click(screen.getByRole('button', {name: 'Import references'}));
    const fromEmpty = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    first.unmount();

    renderList([ARTICLE]);
    await user.click(screen.getByRole('button', {name: 'Import'}));
    const fromToolbar = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);

    expect(fromEmpty).toHaveLength(3);
    expect(fromToolbar).toEqual(fromEmpty);
  });

  it('opens the chosen method', async () => {
    const {onOpenImport} = renderList([]);
    await userEvent.click(screen.getByRole('button', {name: 'Import references'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'File from a reference manager'}));
    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });

  it('routes Zotero to settings when it is not configured', async () => {
    zotero.data = null;
    const {onOpenImport} = renderList([]);
    await userEvent.click(screen.getByRole('button', {name: 'Import references'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Zotero library'}));
    expect(onOpenImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/settings');
  });
});
