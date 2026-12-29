/**
 * How a list was left when a record was opened from it, so that it comes back as it was: the search, and the row,
 * with where it stood. Kept only until the list shows again; going to another place of the project forgets it.
 */
import type {ScreeningPhase, ScreeningRecordRow} from '@/services/screeningService';

interface LeftRow {
  /** Assignment ids: the row, then those that may take its place, the next ones first. */
  ids: readonly string[];
  /** Px under the top of the list; null when it was not in sight. */
  top: number | null;
}

const searches = new Map<string, string>();
const leftRows = new Map<string, LeftRow>();

export const listKey = (projectId: string, list: ScreeningPhase | 'second_look') => `${projectId}:${list}`;

export const leftSearch = (key: string) => searches.get(key) ?? '';
export const rememberSearch = (key: string, search: string) => searches.set(key, search);
export const forgetSearch = (key: string) => searches.delete(key);

export const leftRow = (key: string) => leftRows.get(key) ?? null;
export const forgetRow = (key: string) => leftRows.delete(key);

/** `rows` as the list has them. */
export function rememberRow(key: string, row: ScreeningRecordRow, rows: readonly ScreeningRecordRow[]) {
  const ids = rows.map((one) => one.assignment_id);
  const at = ids.indexOf(row.assignment_id);
  leftRows.set(key, {
    ids: [row.assignment_id, ...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0)).reverse()],
    top: topInSight(row.assignment_id),
  });
}

/** Forgets every list but the one the person is in, or in a record of. */
export function forgetLists(except: string | null) {
  for (const memory of [searches, leftRows]) {
    for (const key of [...memory.keys()]) {
      if (key !== except) memory.delete(key);
    }
  }
}

const topOf = (row: Element, scroller: Element) => row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;

/** Scrolls the list so that the row of `element` stands `top` px under its top. */
export function putAt(element: Element, top: number) {
  const row = element.closest('[data-record-row]');
  const scroller = element.closest('[data-record-scroller]');
  if (row && scroller) scroller.scrollTop += topOf(row, scroller) - top;
}

function topInSight(id: string): number | null {
  const scroller = document.querySelector('[data-record-scroller]');
  const row = [...(scroller?.querySelectorAll<HTMLElement>('[data-record-row]') ?? [])].find(
    (element) => element.dataset.recordRow === id,
  );
  if (!scroller || !row) return null;
  const top = topOf(row, scroller);
  return top >= 0 && top < scroller.getBoundingClientRect().height ? top : null;
}
