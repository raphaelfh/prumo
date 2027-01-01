import type {ArticleSidePanelView} from '@/components/articles/ArticleSidePanel';

/** One article form: which article, and which side of it. */
export interface ArticleSelection {
  mode: 'add' | 'edit';
  articleId: string | null;
  view: ArticleSidePanelView;
}

/** The form that an address of the Articles page names. */
export function articleSelectionOf(params: URLSearchParams): ArticleSelection | null {
  const mode = params.get('articleEditor');
  const named = params.get('articleView');
  const view = named === 'document' || named === 'related' ? named : 'details';
  if (mode === 'add') return {mode, articleId: null, view};
  const articleId = params.get('articleId');
  return mode === 'edit' && articleId ? {mode, articleId, view} : null;
}

/** Another one means another mode or article; the view alone does not make it another. */
export const keyOf = (selection: ArticleSelection | null) =>
  selection ? `${selection.mode}:${selection.articleId ?? ''}` : '';
