/**
 * The empty project: Import articles (the same menu as the toolbar), Add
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
const member = vi.hoisted(() => ({role: 'reviewer'}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: member.role, isManager: false, loading: false}),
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
      <ArticlesList removedDuplicateIds={[]} articles={articles} projectId="p1" {...handlers}/>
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
  it('offers the ways to add references, and the eligibility criteria', async () => {
    const {onOpenAddArticle} = renderList([]);

    expect(screen.getByRole('button', {name: 'Import articles'})).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));
    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', {name: 'See the eligibility criteria'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
  });

  it('offers a viewer none of them, and says who can', () => {
    member.role = 'viewer';
    renderList([]);
    member.role = 'reviewer';

    expect(screen.getByText('A manager or a reviewer adds the articles. They will show here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Import articles'})).toBeNull();
    expect(screen.queryByRole('link', {name: 'Search PubMed'})).toBeNull();
  });

  it('the empty state and the toolbar open the same three import methods', async () => {
    const user = userEvent.setup();
    const first = renderList([]);
    await user.click(screen.getByRole('button', {name: 'Import articles'}));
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
    await userEvent.click(screen.getByRole('button', {name: 'Import articles'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'File from a reference manager'}));
    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });

  it('routes Zotero to settings when it is not configured', async () => {
    zotero.data = null;
    const {onOpenImport} = renderList([]);
    await userEvent.click(screen.getByRole('button', {name: 'Import articles'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Zotero library'}));
    expect(onOpenImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/settings');
  });
});
