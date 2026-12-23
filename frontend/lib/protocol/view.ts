/** The address parameter that names the view of the protocol page. */
export const VIEW_PARAM = 'protocolTab';

/** The criteria board, the second view of the research question; anything else is the document. */
export const isBoard = (params: URLSearchParams): boolean => params.get(VIEW_PARAM) === 'board';
