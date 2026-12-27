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

/** The new address of an old link to the strategy, which was a view of the section now called Sources; or null. */
export function oldStrategyLink(params: URLSearchParams): URLSearchParams | null {
  if (params.get('tab') !== 'search' || params.get('searchTab') !== 'strategy') return null;
  const next = new URLSearchParams(params);
  for (const name of ['searchTab', 'searchPanel', 'section']) next.delete(name);
  next.set('tab', 'protocol');
  next.set(VIEW_PARAM, 'search');
  return next;
}
