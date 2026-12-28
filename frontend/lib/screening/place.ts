/**
 * The one reader of Screening's address: which view it opens, of which phase, on which record, and
 * whether Setup opens with it. Addresses of before the new views keep working: `replaceWith` is the
 * address that takes their place, once, or null when the address is already the current one.
 */
import {readPdfFilter} from '@/lib/screening/pdfFilter';
import type {ScreeningPhase} from '@/services/screeningService';

const VIEW = 'screeningTab';

/** What says where in a view. All who write another address clear these first. */
export const PLACE_PARAMS = ['article', 'phase', 'read', 'list', 'pdf', 'status'] as const;

export type ScreeningView = 'home' | 'queue' | 'all_records' | 'second_look' | 'duplicates' | 'calibration';

export interface ScreeningPlace {
  /** The view; with a `record` open, where its Back goes. */
  view: ScreeningView;
  /** The phase of the view or of the record. A Second look list holds both and says title/abstract. */
  phase: ScreeningPhase;
  /** The article whose record is open. Duplicates reads its own. */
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

/** What `full_text` means: the first that fits wins. */
function fullTextPlace(params: URLSearchParams, record: string | null): ScreeningView {
  if (params.get('read') === '1') return 'queue';
  if (params.get('list') === '1') return 'all_records';
  if (record !== null) return 'home';
  const status = params.get('status');
  if (status === 'conflict') return 'second_look';
  if (status === 'to_screen') return 'home';
  return status !== null || readPdfFilter(params) ? 'all_records' : 'home';
}

export function screeningPlace(
  params: URLSearchParams,
  {canManage, chosen}: {canManage: boolean; chosen: boolean},
): ScreeningPlace {
  const asked = params.get(VIEW);
  if (canManage && (asked === 'duplicates' || (asked === 'calibration' && chosen))) {
    return {view: asked, phase: 'title_abstract', record: null, setup: false, replaceWith: null};
  }

  const homeOnly = asked === 'settings' || asked === 'duplicates' || asked === 'calibration';
  const record = homeOnly ? null : params.get('article') || null;
  const fromSecondLook = asked === 'second_look' && record !== null && params.get('phase') === 'full_text';
  const phase: ScreeningPhase = asked === 'full_text' || fromSecondLook ? 'full_text' : 'title_abstract';
  let view: ScreeningView = 'home';
  if (asked === 'second_look' || asked === 'all_records') view = asked;
  else if (asked === 'full_text') view = fullTextPlace(params, record);
  else if (!homeOnly) view = titlePlace(params, record);

  // Second look without a record is one list for both phases.
  const bothPhases = view === 'second_look' && record === null;
  let value: string = view === 'home' || view === 'queue' ? 'title_abstract' : view;
  if (asked === 'full_text' && !bothPhases) value = 'full_text';

  const next = new URLSearchParams(params);
  if (asked !== null || value !== 'title_abstract') next.set(VIEW, value);
  const keeps = new Set<string>();
  if (record !== null) keeps.add('article');
  if (view === 'queue') keeps.add('read');
  if (fromSecondLook) keeps.add('phase');
  if (asked === 'full_text' && view === 'all_records') {
    next.set('list', '1');
    keeps.add('list');
    if (readPdfFilter(params)) keeps.add('pdf');
  }
  PLACE_PARAMS.filter((name) => !keeps.has(name)).forEach((name) => next.delete(name));

  return {
    view,
    phase: bothPhases ? 'title_abstract' : phase,
    record,
    setup: asked === 'settings',
    replaceWith: next.toString() === params.toString() ? null : next,
  };
}
