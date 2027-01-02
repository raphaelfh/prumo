/** What `articlesService` answers when an article is added or saved, for a test that mocks it. */
import type {ArticleColumns} from '@/lib/articleColumns';
import type {insertArticle, updateArticle} from '@/services/articlesService';

export const articleAdded =
  (id: string): typeof insertArticle =>
  async (_projectId, columns) => ({ok: true, data: {id, stored: columns}});

export const articleSaved: typeof updateArticle = async (_projectId, _id, changes, seen) => ({
  ok: true,
  data: {clash: [], now: {...seen, ...changes} as ArticleColumns},
});
