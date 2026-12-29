/**
 * Who decides, and what the screening home says, from the records read. The numbers use only what the caller
 * may already see: a colleague's answer that still waits never moves one.
 */
import {inMyQueue} from '@/lib/screening/records';
import type {ScreeningConfigRead, ScreeningPhase, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';

type Row = ScreeningRecordRow;

const DECIDED: ReadonlySet<Row['status']> = new Set(['included', 'excluded', 'maybe', 'not_retrieved']);

export interface HomeCounts {
  /** Records somebody is asked about: the ones selected elsewhere are left out. */
  total: number;
  /** Answered by me, or with an outcome or a difference I may see. */
  answered: number;
  /** With an outcome; all a viewer counts. */
  decided: number;
  /** Waiting for my answer in the queue. */
  left: number;
  /** I answered, and a second person has not. */
  waiting: number;
  /** Articles kept out of my queue as possible duplicates. */
  held: string[];
}

export function homeCounts(rows: Row[]): HomeCounts {
  const asked = rows.filter((row) => !row.selected_elsewhere);
  return {
    total: asked.length,
    answered: asked.filter((row) => row.my_decision !== null || DECIDED.has(row.status) || row.status === 'conflict')
      .length,
    decided: asked.filter((row) => DECIDED.has(row.status)).length,
    left: asked.filter(inMyQueue).length,
    waiting: asked.filter((row) => row.status === 'waiting').length,
    held: asked.filter((row) => row.status === 'to_screen' && row.held_as_duplicate).map((row) => row.article_id),
  };
}

/** My answers as the server dates them, newest first. */
export function lastAnswers(rows: Row[]): Row[] {
  const time = (row: Row) => Date.parse(row.my_answered_at ?? '');
  return rows
    .filter((row) => row.my_answered_at && row.my_decision)
    .sort((a, b) => time(b) - time(a))
    .slice(0, 10);
}

/** The record the home names, and whether Undo takes that very answer back. */
export function lastRecord(
  rows: Row[],
  undoable: ScreeningRecordsRead['undoable'],
): {row: Row; undo: boolean} | null {
  const target = undoable && rows.find((row) => row.assignment_id === undoable.assignment_id && row.my_decision);
  if (target) return {row: target, undo: true};
  const [newest] = lastAnswers(rows);
  return newest ? {row: newest, undo: false} : null;
}

// The title/abstract key is the one of before full text had its own, so nobody sees "new records".
const doneKey = (userId: string, projectId: string, phase: ScreeningPhase) =>
  `prumo:screening-done:${userId}:${projectId}${phase === 'full_text' ? ':full_text' : ''}`;

/** This browser saw nothing left of `total`; `held` are the possible duplicates that waited then. */
export function rememberDone(
  userId: string,
  projectId: string,
  phase: ScreeningPhase,
  {held, total}: {held: string[]; total: number},
): void {
  try {
    localStorage.setItem(doneKey(userId, projectId, phase), JSON.stringify({held, total}));
  } catch {
    /* ignore */
  }
}

/**
 * Whether what is left arrived after the person finished: no released duplicate is among it, and
 * `total` grew by as much. An answer that was taken back is left again, but is not new.
 */
export function isNewRecords(
  userId: string,
  projectId: string,
  phase: ScreeningPhase,
  left: string[],
  total: number,
): boolean {
  try {
    const done = JSON.parse(localStorage.getItem(doneKey(userId, projectId, phase)) ?? 'null') as {
      held: string[];
      total: number;
    } | null;
    return done !== null && total - done.total >= left.length && !left.some((id) => done.held.includes(id));
  } catch {
    return false;
  }
}

export type Decides = NonNullable<ScreeningConfigRead['title_abstract_decides']>;

const byCount = (count: number): Decides => (count > 1 ? 'two_people' : 'one_person');

/** Who decides, per phase; null while nothing is chosen. An API of before the fields gives counts. */
export function whoDecides(config: ScreeningConfigRead): {title_abstract: Decides | null; full_text: Decides | null} {
  const {reviewer_count: ta, full_text_reviewer_count: ft} = config;
  return {
    title_abstract: config.title_abstract_decides ?? (ta === null ? null : byCount(ta)),
    full_text: config.full_text_decides ?? (ft !== null ? byCount(ft) : ta === null ? null : 'none'),
  };
}

/** The AI also reads every title/abstract record. An older server sends no such field. */
export const isAiMatchOn = (config: ScreeningConfigRead): boolean => config.ai?.title_abstract.match === true;

/** One person decides, and reads what the AI found before the answer: records come by its match. */
export const isAiFirst = (config: ScreeningConfigRead): boolean =>
  isAiMatchOn(config) && config.ai?.title_abstract.shows === 'before' && whoDecides(config).title_abstract === 'one_person';

/** What the choice in force lets the AI show this person, as one word: with another one nothing it showed counts any more. */
export function aiChoice(config: ScreeningConfigRead | undefined): string {
  if (!config || !config.can_review || !isAiMatchOn(config)) return 'off';
  return isAiFirst(config) ? 'first' : `after:${whoDecides(config).title_abstract}`;
}

export function hasFullTextStep(config: ScreeningConfigRead): boolean {
  const decides = whoDecides(config).full_text;
  return decides === 'one_person' || decides === 'two_people';
}
