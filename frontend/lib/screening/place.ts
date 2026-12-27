/**
 * The one reader of Screening's address: which view it opens, on which record, and whether Setup
 * opens with it. Addresses of before the new views keep working: `replaceWith` is the address
 * that takes their place, once, or null when the address is already the current one.
 */
const VIEW = 'screeningTab';

export type ScreeningView =
  | 'home'
  | 'queue'
  | 'all_records'
  | 'second_look'
  | 'full_text'
  | 'duplicates'
  | 'calibration';

export interface ScreeningPlace {
  /** The view; with a `record` open, where its Back goes. */
  view: ScreeningView;
  /** The article whose record is open. Full text and Duplicates read their own. */
  record: string | null;
  setup: boolean;
  replaceWith: URLSearchParams | null;
}

/** What `title_abstract`, no view and an unknown one mean. */
function titlePlace(params: URLSearchParams, record: string | null): ScreeningView {
  if (params.get('read') === '1') return 'queue';
  const status = params.get('status');
  if (record !== null || status === null || status === 'to_screen') return 'home';
  return status === 'conflict' ? 'second_look' : 'all_records';
}

export function screeningPlace(
  params: URLSearchParams,
  {canManage, chosen}: {canManage: boolean; chosen: boolean},
): ScreeningPlace {
  const asked = params.get(VIEW);
  if (asked === 'full_text' || (canManage && (asked === 'duplicates' || (asked === 'calibration' && chosen)))) {
    return {view: asked, record: null, setup: false, replaceWith: null};
  }

  const homeOnly = asked === 'settings' || asked === 'duplicates' || asked === 'calibration';
  const record = homeOnly ? null : params.get('article') || null;
  let view: ScreeningView = 'home';
  if (asked === 'second_look' || asked === 'all_records') view = asked;
  else if (!homeOnly) view = titlePlace(params, record);

  const next = new URLSearchParams(params);
  const value = view === 'home' || view === 'queue' ? 'title_abstract' : view;
  if (asked !== null || value !== 'title_abstract') next.set(VIEW, value);
  next.delete('status');
  if (view !== 'queue') next.delete('read');
  if (record === null) next.delete('article');
  return {view, record, setup: asked === 'settings', replaceWith: next.toString() === params.toString() ? null : next};
}
