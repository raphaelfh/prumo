/**
 * The one reader of Screening's address: which view it opens, of which phase, with which filter, on
 * which record, and whether Setup opens with it. Addresses of before these views keep working:
 * `replaceWith` is the address that takes their place, once, or null when the address is already the
 * current one.
 */
import {readPdfFilter} from '@/lib/screening/pdfFilter';
import type {ScreeningPhase} from '@/services/screeningService';

const VIEW = 'screeningTab';

/** What says where in a view. All who write another address clear these first; `list` and `status` are old ones. */
export const PLACE_PARAMS = ['article', 'phase', 'read', 'show', 'pdf', 'list', 'status', 'compare'] as const;

/** The articles that Duplicates compares because a person selected them; null for the groups that wait. */
export function readCompared(params: URLSearchParams): string[] | null {
  const ids = (params.get('compare') ?? '').split(',').filter(Boolean);
  return ids.length > 0 ? ids : null;
}

/** The address, within the project, where `articleIds` are compared. */
export const compareSearch = (articleIds: readonly string[]) =>
  `?tab=screening&${VIEW}=duplicates&compare=${articleIds.join(',')}`;

/** The history state with which a control outside a view leads to it: its heading takes the focus. */
export const TO_HEADING = {toHeading: true} as const;

/** `ai_check`: the result of the last random check. */
export type ScreeningView = 'list' | 'queue' | 'second_look' | 'duplicates' | 'ai_check';

export const SHOWS = ['to_screen', 'answered', 'all', 'ai_excluded'] as const;
/** Which records the list of a phase shows. */
export type Show = (typeof SHOWS)[number];

export interface ScreeningPlace {
  /** The view; with a `record` open, where its Back goes. */
  view: ScreeningView;
  /** The phase of the view or of the record. A To resolve list holds both and says title/abstract. */
  phase: ScreeningPhase;
  /** The filter of the list; null while nobody chose one. */
  show: Show | null;
  /** The article whose record is open. Duplicates reads its own. */
  record: string | null;
  setup: boolean;
  replaceWith: URLSearchParams | null;
}

/** Screening was opened, and no place in it named. */
export function isLanding(params: URLSearchParams): boolean {
  return !params.has(VIEW) && !PLACE_PARAMS.some((name) => params.has(name));
}

/** The filter, also of the addresses that named it in another way. `second_look` was one of them. */
function readShow(params: URLSearchParams, asked: string | null, record: string | null): Show | 'second_look' | null {
  const isFullText = asked === 'full_text';
  const show = SHOWS.find((one) => one === params.get('show'));
  if (show) return show;
  if (asked === 'all_records' || (isFullText && params.get('list') === '1')) return 'all';
  const status = record === null ? params.get('status') : null;
  if (status === 'conflict') return 'second_look';
  if (status === 'to_screen') return status;
  return status !== null || (isFullText && readPdfFilter(params)) ? 'all' : null;
}

export function screeningPlace(params: URLSearchParams, {canManage}: {canManage: boolean}): ScreeningPlace {
  const asked = params.get(VIEW);
  const nowhere = {show: null, record: null, setup: false, replaceWith: null};
  if (canManage && asked === 'duplicates') return {...nowhere, view: asked, phase: 'title_abstract'};

  if (asked === 'ai_check') return {...nowhere, view: asked, phase: 'title_abstract'};

  // `calibration` was a view of its own: what it held is chosen in Setup.
  const setup = asked === 'settings' || asked === 'calibration';
  const listOnly = setup || asked === 'duplicates';
  const record = listOnly ? null : params.get('article') || null;
  let view: ScreeningView = 'list';
  let show: Show | null = null;
  if (asked === 'second_look') view = asked;
  else if (!listOnly && params.get('read') === '1') view = 'queue';
  else if (!listOnly) {
    const read = readShow(params, asked, record);
    if (read === 'second_look') view = read;
    else show = read;
  }

  const fromToResolve = asked === 'second_look' && record !== null && params.get('phase') === 'full_text';
  // To resolve without a record is one list for both phases.
  const isFullText = fromToResolve || (asked === 'full_text' && view !== 'second_look');
  const phase: ScreeningPhase = isFullText ? 'full_text' : 'title_abstract';

  const next = new URLSearchParams(params);
  const value = view === 'second_look' ? view : phase;
  if (asked !== null || value !== 'title_abstract') next.set(VIEW, value);
  const keeps = new Set<string>();
  if (record !== null) keeps.add('article');
  if (view === 'queue') keeps.add('read');
  if (fromToResolve) keeps.add('phase');
  if (show !== null) {
    next.set('show', show);
    keeps.add('show');
  }
  if (isFullText && show !== null && readPdfFilter(params)) keeps.add('pdf');
  PLACE_PARAMS.filter((name) => !keeps.has(name)).forEach((name) => next.delete(name));

  return {view, phase, show, record, setup, replaceWith: next.toString() === params.toString() ? null : next};
}
