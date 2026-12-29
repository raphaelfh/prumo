/** The one order of the records to screen, shared by the answer queue and the list, and what each filter of the list holds. */
import type {Show} from '@/lib/screening/place';
import {inMyQueue, inQueueOrder} from '@/lib/screening/records';
import type {ScreeningAiCheckRead, ScreeningAiOrderRead} from '@/services/screeningAiService';
import type {ScreeningRecordRow} from '@/services/screeningService';

type Row = ScreeningRecordRow;

export interface QueueOrder {
  /** The person's own sorting counts: neither AI first nor a random check is on. */
  isOwn: boolean;
  /** By AI match, or as a random check drew them; null while there is no such order. */
  places: ReadonlyMap<string, number> | null;
}

/** The next records of the draw, the ones the person passed first. */
export const placesByDraw = ({next}: ScreeningAiCheckRead): ReadonlyMap<string, number> =>
  new Map((next ?? []).map((id, place) => [id, place]));

export function placesByMatch({above, below, not_scored}: ScreeningAiOrderRead): ReadonlyMap<string, number> {
  return new Map([...above, ...below, ...not_scored].map((id, place) => [id, place]));
}

/**
 * By the places given, and in the starting order while they are not read; else the person's own
 * sorting; else the starting order. A record that came since the order was read stands behind the others.
 */
export function rankInQueue(row: Row, {isOwn, places}: QueueOrder): number {
  if (places) return places.get(row.assignment_id) ?? places.size + row.queue_rank;
  return (isOwn ? row.my_place : null) ?? row.queue_rank;
}

/** The AI excluded it alone, and no person has answered it. */
export const isExcludedByAi = (row: Row) => row.outcome_kind === 'ai' && row.outcome === 'exclude';

/** What each filter of the list holds: never what a colleague answered. */
export const HOLDS: Record<Show, (row: Row) => boolean> = {
  to_screen: inMyQueue,
  answered: (row) => row.my_decision !== null,
  all: () => true,
  ai_excluded: isExcludedByAi,
};

/** My answers, newest first. */
export function answeredFirst(rows: readonly Row[]): Row[] {
  return rows
    .filter(HOLDS.answered)
    .map((row) => ({row, at: row.my_answered_at ? Date.parse(row.my_answered_at) : 0}))
    .sort((a, b) => b.at - a.at || a.row.queue_rank - b.row.queue_rank)
    .map(({row}) => row);
}

export function recordsOf(rows: Row[], show: Show, order: QueueOrder): Row[] {
  if (show === 'answered') return answeredFirst(rows);
  if (show !== 'to_screen') return inQueueOrder(rows.filter(HOLDS[show]));
  return rows.filter(HOLDS.to_screen).sort((a, b) => rankInQueue(a, order) - rankInQueue(b, order));
}
