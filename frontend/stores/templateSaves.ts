/**
 * Every write of the extraction form that is under way or was refused, by
 * template id.
 *
 * A question's details save as the person goes, so no form holds them: what
 * was typed waits here until the server holds it, and stays here when the
 * server refused it. That is what lets another question be opened, or the
 * page be left and come back to, without losing an edit, and what Publish
 * asks before it goes live. Kept in memory only; it goes with the account.
 */
import {create} from 'zustand';

import type {ExtractionFieldUpdate} from '@/types/extraction';

export interface FieldSave {
  id: number;
  fieldId: string;
  /** The question's label when it was edited: names it in messages. */
  label: string;
  updates: ExtractionFieldUpdate;
  /** `saved`: the server holds it, the list on screen does not show it yet. */
  status: 'saving' | 'saved' | 'failed';
  /** Why it was refused; null unless `failed`. */
  reason: string | null;
}

/** A new question that was not added: what was typed, to change or to send again. */
export interface RefusedQuestion {
  clientKey: string;
  sectionId: string;
  label: string;
  reason: string;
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
      (shown, save) => (save.fieldId === row.id ? {...shown, ...save.updates} : shown),
      row,
    ),
  );
}

/** Forgets what was refused: the template went back to another version. */
export const forgetRefused = (templateId: string): void => patch(templateId, {fields: [], questions: []});

/** Forgets the edits of one question: it was deleted. */
export const forgetSavesOfField = (templateId: string, fieldId: string): void =>
  setFieldSaves(templateId, fieldSaves(templateId).filter((save) => save.fieldId !== fieldId));

export function clearAllTemplateSaves(): void {
  account += 1;
  useStore.setState({}, true);
}
