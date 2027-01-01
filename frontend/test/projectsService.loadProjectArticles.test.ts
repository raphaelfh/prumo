import {beforeEach, describe, expect, it, vi} from 'vitest';

// The paging, ordering and dedupe contract lives with the shared helper and is
// pinned in test/services/articlesService.test.ts. This file only checks that
// the project view delegates to it with the list projection.
vi.mock('@/services/articlesService', () => ({selectAllProjectArticles: vi.fn()}));

import {selectAllProjectArticles} from '@/services/articlesService';
import type {ArticleExtras, LibraryArticle} from '@/lib/libraryArticle';
import {loadArticleExtras, loadProjectArticles} from '@/services/projectsService';

const selectAll = vi.mocked(selectAllProjectArticles);

describe('loadProjectArticles', () => {
  beforeEach(() => {
    selectAll.mockReset();
  });

  it('delegates to the shared project article pager', async () => {
    const articles = [{id: 'a1'}, {id: 'a2'}] as LibraryArticle[];
    selectAll.mockResolvedValue(articles);

    const result = await loadProjectArticles('p1');

    expect(result).toEqual({ok: true, data: articles});
    expect(selectAll).toHaveBeenCalledTimes(1);
    const [projectId, columns] = selectAll.mock.calls[0];
    expect(projectId).toBe('p1');
    expect(columns).toContain('created_at');
    // 6.9 MB for 3,000 articles with these: they are read once they are shown or searched.
    expect(columns).not.toContain('abstract');
    expect(columns).not.toContain('source_payload');
  });

  it('reads the columns it left out, by id, when asked', async () => {
    const extras: ArticleExtras[] = [{id: 'a1', abstract: 'Text'}];
    selectAll.mockResolvedValue(extras);

    const result = await loadArticleExtras('p1', ['abstract', 'mesh_terms']);

    expect(result).toEqual({ok: true, data: extras});
    expect(selectAll).toHaveBeenCalledWith('p1', 'id, abstract, mesh_terms');
  });

  it('turns a pager failure into an ErrorResult', async () => {
    selectAll.mockRejectedValue(new Error('boom'));

    const result = await loadProjectArticles('p1');

    expect(result.ok).toBe(false);
  });
});
