/** The address parameter that names the view of the protocol page. */
export const VIEW_PARAM = 'protocolTab';

/** The document, the criteria board (the second view of the research question), and the search strategy. */
export type ProtocolView = 'document' | 'board' | 'search';

/** The view an address names; anything else is the document. */
export function viewOf(params: URLSearchParams): ProtocolView {
  const named = params.get(VIEW_PARAM);
  return named === 'board' || named === 'search' ? named : 'document';
}

export const searchViewLink = (projectId: string): string => `/projects/${projectId}?tab=protocol&${VIEW_PARAM}=search`;

/** The two views of the Articles page, and the parameter that names them. */
export type ArticlesView = 'articles' | 'sources';
export const ARTICLES_VIEW_PARAM = 'articlesTab';

/** The view an address of the Articles page names; anything else is the articles. */
export function articlesViewOf(params: URLSearchParams): ArticlesView {
  return params.get(ARTICLES_VIEW_PARAM) === 'sources' ? 'sources' : 'articles';
}

export const sourcesLink = (projectId: string): string =>
  `/projects/${projectId}?tab=articles&${ARTICLES_VIEW_PARAM}=sources`;

/** The history state of a link to Sources: the control that was pressed is gone there, so the view takes the focus. */
export const FOCUS_SOURCES = {focusSources: true} as const;

/**
 * The new address of an old link to the section Search, or null: its strategy is a view of the protocol,
 * the rest of it the Sources view of Articles, with the panel it names.
 */
export function oldSearchLink(params: URLSearchParams): URLSearchParams | null {
  if (params.get('tab') !== 'search') return null;
  const next = new URLSearchParams(params);
  const drop = (...names: string[]) => names.forEach((name) => next.delete(name));
  if (params.get('searchTab') === 'strategy') {
    drop('searchTab', 'searchPanel', 'section');
    next.set('tab', 'protocol');
    next.set(VIEW_PARAM, 'search');
  } else {
    drop('searchTab', 'articleId', 'articleEditor', 'articleView');
    next.set('tab', 'articles');
    next.set(ARTICLES_VIEW_PARAM, 'sources');
  }
  return next;
}
