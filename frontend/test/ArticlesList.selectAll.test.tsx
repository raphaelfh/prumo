/**
 * The checkbox over the rows speaks of the rows shown and of no others: what was selected under another filter
 * stays selected, and the count says so.
 */
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, render, screen} from '@testing-library/react';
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

// Two searches of equal size.
const ARTICLES = ['Sepsis one', 'Sepsis two', 'Stroke one', 'Stroke two'].map(
  (title, n) => ({id: `a${n}`, title, project_id: 'p1'}) as Article,
);

const all = () => screen.getByRole('checkbox', {name: 'Select all'});
const row = (title: string) => screen.getByRole('checkbox', {name: `Select ${title}`});
const show = (words: string) => fireEvent.change(screen.getByRole('textbox'), {target: {value: words}});

describe('the checkbox over the rows', () => {
  beforeEach(() => {
    render(
      <MemoryRouter>
        <ArticlesList
          articles={ARTICLES}
          removedDuplicateIds={[]}
          projectId="p1"
          onOpenImport={vi.fn()}
          onOpenAddArticle={vi.fn()}
          onArticlesChange={vi.fn()}
          onArticleClick={vi.fn()}
        />
      </MemoryRouter>,
      {wrapper: createQueryWrapper().wrapper},
    );
  });

  it('is ticked only while every row shown is, and adds the rows shown to the others', async () => {
    show('Sepsis');
    await userEvent.click(all());
    expect(all()).toBeChecked();

    show('Stroke');
    expect(row('Stroke one')).not.toBeChecked();
    expect(all()).not.toBeChecked();
    await userEvent.click(row('Stroke one'));
    expect(all()).not.toBeChecked();
    await userEvent.click(row('Stroke two'));
    expect(all()).toBeChecked();
    expect(screen.getByText('4 selected')).toBeInTheDocument();
  });

  it('unticked, it clears the rows shown and keeps the others', async () => {
    show('Sepsis');
    await userEvent.click(all());
    show('Stroke');
    await userEvent.click(all());
    expect(screen.getByText('4 selected')).toBeInTheDocument();
    await userEvent.click(all());

    expect(row('Stroke one')).not.toBeChecked();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    show('Sepsis');
    expect(row('Sepsis one')).toBeChecked();
    expect(all()).toBeChecked();
  });

  it('the key that selects all does the same, and Escape clears them all', async () => {
    await userEvent.click(row('Sepsis one'));
    show('Stroke');
    fireEvent.keyDown(window, {key: 'a', ctrlKey: true});
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    fireEvent.keyDown(window, {key: 'Escape'});
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it('is not ticked over no rows', () => {
    show('Nothing');
    expect(screen.queryByRole('checkbox', {name: 'Select all', checked: true})).toBeNull();
  });
});
