/**
 * Every write of the extraction form that is under way or was refused, by
 * template id.
 *
 * Questions and sections save as the person goes, so no form holds them: what
 * was typed waits here until the server holds it, and stays here when the
 * server refused it. That is what lets another question be opened, or the
 * page be left and come back to, without losing an edit, and what Publish
 * asks before it goes live. Kept in memory only; it goes with the account.
 */
import {create} from 'zustand';

import {t} from '@/lib/copy';
import type {UpdateSectionChanges} from '@/services/templateService';
import type {ExtractionFieldUpdate} from '@/types/extraction';

/** An edit of one question or of one section: the columns it changes, and only those. */
export type RowEdit = {
  rowId: string;
  /** What the question or section was called when it was edited: names it in messages. */
  label: string;
} & ({kind: 'question'; updates: ExtractionFieldUpdate} | {kind: 'section'; updates: UpdateSectionChanges});

export type FieldSave = RowEdit & {
  id: number;
  /** The edits of one choice share it: they go, go again and are given up together. */
  choice: number;
  /** `saved`: the server holds it, the list on screen does not show it yet. */
  status: 'saving' | 'saved' | 'failed';
  /** Why it was refused; null unless `failed`. */
  reason: string | null;
};

/** A new question that was not added: what was typed, to change or to send again. */
export interface RefusedQuestion {
  clientKey: string;
  sectionId: string;
  label: string;
  /** The label of its first try, which may have arrived: the next one is recognised by it. */
  firstLabel: string;
  /** What was changed in it since it was named. */
  changes: ExtractionFieldUpdate;
  reason: string;
  /** The request that got no answer: the question may be there. Null when it is not. */
  requestId: string | null;
}

interface TemplateSaves {
  fields: readonly FieldSave[];
  questions: readonly RefusedQuestion[];
  /** Writes under way, those of sections and new questions included. */
  running: number;
}

const NONE: TemplateSaves = {fields: [], questions: [], running: 0};

const useStore = create<Record<string, TemplateSaves>>(() => ({}));

/** One more at each change of account. What an earlier one typed or sent counts for nothing now. */
let account = 0;

/** The account of this moment: read it when a form opens, and give it back with what is typed there. */
export const savesAccount = (): number => account;

const savesOf = (templateId: string): TemplateSaves => useStore.getState()[templateId] ?? NONE;

const patch = (templateId: string, change: Partial<TemplateSaves>): void =>
  useStore.setState({[templateId]: {...savesOf(templateId), ...change}});

export const useFieldSaveList = (templateId: string): readonly FieldSave[] =>
  useStore((state) => (state[templateId] ?? NONE).fields);

/** Whether a change of this template is still on its way to the server. */
export const useTemplateSaving = (templateId: string): boolean =>
  useStore((state) => (state[templateId] ?? NONE).running > 0);

/** Something waits here that the server does not hold: only the end of the session, or of the page, loses it. */
const anyUnsaved = (state: Record<string, TemplateSaves>): boolean =>
  Object.values(state).some(
    ({fields, questions, running}) => running > 0 || questions.length > 0 || fields.some((save) => save.status === 'failed'),
  );

export const anyUnsavedTemplate = (): boolean => anyUnsaved(useStore.getState());
export const useAnyUnsavedTemplate = (): boolean => useStore(anyUnsaved);

/** The same list, for the save queue and handlers (not a subscription). */
export const fieldSaves = (templateId: string): readonly FieldSave[] => savesOf(templateId).fields;

export const setFieldSaves = (templateId: string, fields: readonly FieldSave[]): void =>
  patch(templateId, {fields});

export const useRefusedQuestions = (templateId: string): readonly RefusedQuestion[] =>
  useStore((state) => (state[templateId] ?? NONE).questions);

/** Keeps the question, in its place when it is there already. */
export function keepRefusedQuestion(templateId: string, question: RefusedQuestion): void {
  const {questions} = savesOf(templateId);
  const isThere = questions.some(({clientKey}) => clientKey === question.clientKey);
  patch(templateId, {
    questions: isThere
      ? questions.map((other) => (other.clientKey === question.clientKey ? question : other))
      : [...questions, question],
  });
}

/** Lays `updates` over the question. */
export const withChanges = (question: RefusedQuestion, {label, ...updates}: ExtractionFieldUpdate): RefusedQuestion => ({
  ...question,
  label: label ?? question.label,
  changes: {...question.changes, ...updates},
});

/** What was typed in a question while it was refused goes to where it waits. */
export function changeRefusedQuestion(templateId: string, clientKey: string, updates: ExtractionFieldUpdate): void {
  const question = savesOf(templateId).questions.find((other) => other.clientKey === clientKey);
  if (question) keepRefusedQuestion(templateId, withChanges(question, updates));
}

export const dropRefusedQuestion = (templateId: string, clientKey: string): void =>
  patch(templateId, {questions: savesOf(templateId).questions.filter((other) => other.clientKey !== clientKey)});

/** Counts `write` as under way until it ends, so Publish waits for it. */
export async function trackTemplateWrite<T>(
  templateId: string,
  write: () => Promise<T>,
): Promise<T> {
  const startedBy = account;
  patch(templateId, {running: savesOf(templateId).running + 1});
  try {
    return await write();
  } finally {
    if (startedBy === account) patch(templateId, {running: savesOf(templateId).running - 1});
  }
}

/** The rows as the person left them: what waits or was refused lies over what was read. */
export function withFieldSaves<T extends {id: string}>(
  rows: readonly T[],
  saves: readonly FieldSave[],
): T[] {
  if (saves.length === 0) return [...rows];
  return rows.map((row) =>
    saves.reduce<T>(
      (shown, save) => (save.rowId === row.id ? {...shown, ...save.updates} : shown),
      row,
    ),
  );
}

/** Forgets what was refused: the template went back to another version. */
export const forgetRefused = (templateId: string): void => patch(templateId, {fields: [], questions: []});

/** Forgets what waits for these questions and sections: they were deleted. */
export function forgetSavesOf(templateId: string, rowIds: ReadonlySet<string>): void {
  const {fields, questions} = savesOf(templateId);
  patch(templateId, {
    fields: fields.filter((save) => !rowIds.has(save.rowId)),
    questions: questions.filter((question) => !rowIds.has(question.sectionId)),
  });
}

/** One more each time a person signs in again on the page they left open. */
const useReturns = create<number>(() => 0);
export const useSessionReturns = (): number => useReturns();
export const noteSessionReturn = (): void => useReturns.setState((count) => count + 1, true);

/** Refused for want of a session alone: it goes again by itself once there is one. */
export const waitsForSession = ({reason}: {reason: string | null}): boolean =>
  reason === t('common', 'errors_authRequired');

export function clearAllTemplateSaves(): void {
  account += 1;
  useStore.setState({}, true);
}
