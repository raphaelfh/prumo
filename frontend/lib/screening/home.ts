/**
 * Who decides, and what the page of a phase says, from the records read. The numbers use only what the caller
 * may already see: a colleague's answer that still waits never moves one.
 */
import {answeredFirst} from '@/lib/screening/listOrder';
import {inMyQueue} from '@/lib/screening/records';
import type {ScreeningConfigRead, ScreeningPhase, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';

type Row = ScreeningRecordRow;

const DECIDED: ReadonlySet<Row['status']> = new Set(['included', 'excluded', 'maybe', 'not_retrieved']);

export interface HomeCounts {
  /** Records somebody is asked about: the ones selected elsewhere are left out. */
  total: number;
  /** With an outcome of people; with the next one, all a viewer counts. */
  decided: number;
  /** Decided by the AI alone, which is no answer of anybody. */
  decidedByAi: number;
  /** Waiting for my answer in the queue. */
  left: number;
  /** I answered, and a second person has not. */
  waiting: number;
  /** Articles kept out of my queue as possible duplicates. */
  held: string[];
}

export function homeCounts(rows: Row[]): HomeCounts {
  const asked = rows.filter((row) => !row.selected_elsewhere);
  const decided = asked.filter((row) => DECIDED.has(row.status));
  const decidedByAi = decided.filter((row) => row.outcome_kind === 'ai').length;
  return {
    total: asked.length,
    decided: decided.length - decidedByAi,
    decidedByAi,
    left: asked.filter(inMyQueue).length,
    waiting: asked.filter((row) => row.status === 'waiting').length,
    held: asked.filter((row) => row.status === 'to_screen' && row.held_as_duplicate).map((row) => row.article_id),
  };
}

/** The last record I answered, and whether Undo takes that very answer back. */
export function lastRecord(
  rows: Row[],
  undoable: ScreeningRecordsRead['undoable'],
): {row: Row; undo: boolean} | null {
  const target = undoable && rows.find((row) => row.assignment_id === undoable.assignment_id && row.my_decision);
  if (target) return {row: target, undo: true};
  const [newest] = answeredFirst(rows.filter((row) => row.my_answered_at));
  return newest ? {row: newest, undo: false} : null;
}

/** A view of Screening that may be the next step, by its name in the address. */
export type StepView = ScreeningPhase | 'second_look' | 'duplicates';

/**
 * Where a person goes on once nothing is left in `here`: what is to resolve, then the records of a phase, then the
 * possible duplicates, which only a manager compares. Null: nothing waits for them.
 */
export function nextStep(here: StepView, waits: Readonly<Record<StepView, number>>): StepView | null {
  const order = ['second_look', 'title_abstract', 'full_text', 'duplicates'] as const;
  return order.find((view) => view !== here && waits[view] > 0) ?? null;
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

/** A random check is open: until it ends nothing the AI found is shown to anybody. */
export const isCheckOpen = (config: ScreeningConfigRead): boolean => config.ai?.title_abstract.checking === true;

/** The stored choice: the AI also reads every title/abstract record. An older server sends no such field. */
export const isAiMatchChosen = (config: ScreeningConfigRead): boolean => config.ai?.title_abstract.match === true;

/** The stored choice: one person decides, and reads what the AI found before the answer. */
export const isAiFirstChosen = (config: ScreeningConfigRead): boolean =>
  isAiMatchChosen(config) && config.ai?.title_abstract.shows === 'before' && whoDecides(config).title_abstract === 'one_person';

/** A manager let the AI decide alone. */
export const isAiOnly = (config: ScreeningConfigRead): boolean => whoDecides(config).title_abstract === 'ai_only';

/** The AI match may show. */
export const isAiMatchOn = (config: ScreeningConfigRead): boolean => isAiMatchChosen(config) && !isCheckOpen(config);

/** AI first is in force: records come by its match. */
export const isAiFirst = (config: ScreeningConfigRead): boolean => isAiFirstChosen(config) && !isCheckOpen(config);

/** What the choice in force lets the AI show this person, as one word: with another one nothing it showed counts any more. */
export function aiChoice(config: ScreeningConfigRead | undefined): string {
  if (config && isCheckOpen(config)) return 'check';
  if (!config || !config.can_review || !isAiMatchOn(config)) return 'off';
  return isAiFirst(config) ? 'first' : `after:${whoDecides(config).title_abstract}`;
}

export function hasFullTextStep(config: ScreeningConfigRead): boolean {
  const decides = whoDecides(config).full_text;
  return decides === 'one_person' || decides === 'two_people';
}
