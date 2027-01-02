/**
 * The one write path of a question's and a section's details: every cell of the grid and every
 * control of the details pane saves through here the moment it is left.
 *
 * Saves run one at a time, in the order they were made. An edit shows at once
 * (`withFieldSaves`) and stays until the list holds it: what the server took is
 * written into the list, so a read that fails afterwards takes nothing away. A
 * refused edit stays too, named in a message, until the person tries again,
 * undoes it or writes over it. A delete takes its turn here too: what was typed
 * before it is saved first, and no edit of what it took is kept or sent.
 *
 * Edits are draft edits: nothing here publishes.
 */
import {useEffect, useState} from 'react';
import {toast} from 'sonner';

import {
  useTemplateConfigCaches,
  type TemplateConfigCaches,
} from '@/hooks/extraction/useTemplateRepublish';
import {ApiError} from '@/integrations/api/client';
import {settleUnanswered} from '@/integrations/api/repeat';
import {t} from '@/lib/copy';
import type {ErrorResult} from '@/lib/error-utils';
import {hasRow, rowsUnder, withFieldChange, withoutRows, withSectionChange} from '@/lib/extraction/structureRows';
import {questionMadeBy, updateField} from '@/services/extractionFieldService';
import {updateSection, type UpdateSectionChanges} from '@/services/templateService';
import {
  dropRefusedQuestion,
  fieldSaves,
  forgetSavesOf,
  savesAccount,
  setFieldSaves,
  trackTemplateWrite,
  useFieldSaveList,
  useRefusedQuestions,
  type FieldSave,
  type RowEdit,
} from '@/stores/templateSaves';
import type {ExtractionFieldUpdate} from '@/types/extraction';

interface SaveContext extends Pick<TemplateConfigCaches, 'confirmStructure' | 'invalidateStructure' | 'isListed'> {
  projectId: string;
  templateId: string;
  /** Whose form this is (`savesAccount`): nothing typed in it is sent or kept for another person. */
  account: number;
}

type ListContext = Pick<SaveContext, 'templateId' | 'invalidateStructure' | 'isListed'>;

/** The question or section an edit belongs to. */
export type EditedRow = Pick<RowEdit, 'rowId' | 'label'>;

let queue: Promise<unknown> = Promise.resolve();
/** Resolves once every save made so far has its answer. */
export const savesSent = (): Promise<unknown> => queue;
let lastId = 0;

/** What is left of a refused edit once `updates` writes over part of it. */
function withoutRewritten(save: FieldSave, updates: FieldSave['updates']): FieldSave | null {
  // A change of type takes the options and units with it: it goes whole.
  if ('field_type' in updates && 'field_type' in save.updates) return null;
  const left = Object.entries(save.updates).filter(([column]) => !(column in updates));
  return left.length === 0 ? null : {...save, updates: Object.fromEntries(left)};
}

/** A newer edit of the row takes the place of what was refused before it. */
export function dropRewritten(
  templateId: string,
  rowId: string,
  updates: FieldSave['updates'],
): void {
  setFieldSaves(
    templateId,
    fieldSaves(templateId).flatMap((other) =>
      other.rowId === rowId && other.status === 'failed'
        ? (withoutRewritten(other, updates) ?? [])
        : other,
    ),
  );
}

function addSave(templateId: string, edit: RowEdit, choice = lastId + 1): FieldSave {
  lastId += 1;
  const save: FieldSave = {id: lastId, choice, ...edit, status: 'saving', reason: null};
  dropRewritten(templateId, edit.rowId, edit.updates);
  setFieldSaves(templateId, [...fieldSaves(templateId), save]);
  return save;
}

const markSaved = (templateId: string, id: number): void =>
  setFieldSaves(
    templateId,
    fieldSaves(templateId).map((save) => (save.id === id ? {...save, status: 'saved'} : save)),
  );

/** Reads the list again after the last save of a run, then lets go of what the list holds. */
async function settle({templateId, account, invalidateStructure}: SaveContext): Promise<void> {
  if (account !== savesAccount()) return;
  if (fieldSaves(templateId).some((save) => save.status === 'saving')) return;
  const held = new Set(
    fieldSaves(templateId).filter((save) => save.status === 'saved').map((save) => save.id),
  );
  await invalidateStructure();
  setFieldSaves(templateId, fieldSaves(templateId).filter((save) => !held.has(save.id)));
}

const write = ({projectId, templateId}: SaveContext, save: FieldSave) =>
  save.kind === 'section'
    ? updateSection(projectId, templateId, save.rowId, save.updates)
    : updateField(projectId, templateId, save.rowId, save.updates);

/** Whether the server refused because the row is gone: somebody else deleted it, and the list read again lacks it. */
export async function wasDeleted(
  {invalidateStructure, isListed}: Pick<TemplateConfigCaches, 'invalidateStructure' | 'isListed'>,
  rowId: string,
  error: Error,
): Promise<boolean> {
  if (!(error instanceof ApiError && error.status === 404)) return false;
  await invalidateStructure();
  return !isListed(rowId);
}

/** Resolves true once the server holds the edit. */
function send(context: SaveContext, save: FieldSave): Promise<boolean> {
  const {templateId, confirmStructure} = context;
  const sent = trackTemplateWrite(templateId, async () => {
    await queue;
    // Refused with an earlier edit of the same choice, or forgotten with its row or its account.
    if (!fieldSaves(templateId).some(({id, status}) => id === save.id && status === 'saving')) return false;
    const result = await write(context, save);
    if (result.ok) {
      await confirmStructure((rows) =>
        save.kind === 'section'
          ? withSectionChange(rows, save.rowId, save.updates)
          : withFieldChange(rows, save.rowId, save.updates),
      );
      markSaved(templateId, save.id);
      return true;
    }
    await refuseFor(context, save, result.error);
    return false;
  });
  queue = sent;
  void sent.then(() => settle(context));
  return sent;
}

const sendAll = async (context: SaveContext, saves: readonly FieldSave[]): Promise<boolean> =>
  (await Promise.all(saves.map((save) => send(context, save)))).every(Boolean);

/** Deletes a question, or a section with all that goes with it, behind the edits made before. */
export function deleteRows(
  {
    templateId,
    confirmStructure,
    readStructure,
  }: {templateId: string} & Pick<TemplateConfigCaches, 'confirmStructure' | 'readStructure'>,
  rowId: string,
  send: () => Promise<ErrorResult<void>>,
): Promise<ErrorResult<void>> {
  const account = savesAccount();
  const sent = trackTemplateWrite(templateId, async (): Promise<ErrorResult<void>> => {
    await queue;
    if (account !== savesAccount()) return {ok: false, error: new Error(t('common', 'errors_authRequired'))};
    const result = await send();
    if (!result.ok) return result;
    const gone = rowsUnder(readStructure() ?? [], rowId);
    await confirmStructure((rows) => withoutRows(rows, gone));
    forgetSavesOf(templateId, gone);
    return result;
  });
  queue = sent;
  return sent;
}

const refusedOf = (templateId: string, choice: number): FieldSave[] =>
  fieldSaves(templateId).filter((save) => save.choice === choice && save.status === 'failed');

const notSaved = (label: string, reason: string): string =>
  t('templateConfig', 'changeNotSaved').replace('{{field}}', label).replace('{{reason}}', reason);

/** Keeps the edit with the reason, and what was to follow it in the same choice. */
function refuse(templateId: string, {id, choice}: FieldSave, reason: string): void {
  const saves = fieldSaves(templateId);
  const kept: FieldSave[] = [];
  const next = saves.flatMap((save, at) => {
    if (save.id !== id && !(save.choice === choice && save.status === 'saving')) return save;
    // What a newer edit already on its way writes over is not worth keeping, nor saying.
    const left = saves
      .slice(at + 1)
      .filter((newer) => newer.rowId === save.rowId)
      .reduce<FieldSave | null>((rest, newer) => rest && withoutRewritten(rest, newer.updates), save);
    if (left === null) return [];
    kept.push({...left, status: 'failed', reason});
    return kept.slice(-1);
  });
  setFieldSaves(templateId, next);
  // None: written over, or forgotten meanwhile, with its row or its account.
  if (kept.length === 0) return;
  toast.error(notSaved(kept[0].label, reason));
}

/** Says why the server refused the edit, and keeps it, unless its row is gone. */
async function refuseFor(context: ListContext, save: FieldSave, error: Error): Promise<void> {
  const isGone = await wasDeleted(context, save.rowId, error);
  refuse(context.templateId, save, isGone ? t('templateConfig', 'questionGone') : error.message);
  if (isGone) forgetSavesOf(context.templateId, new Set([save.rowId]));
}

/** Keeps an edit another path could not save (a new question's, by the insert queue). */
export async function keepRefusedEdit(
  context: ListContext & Pick<SaveContext, 'account'>,
  question: EditedRow,
  updates: ExtractionFieldUpdate,
  error: Error,
): Promise<void> {
  if (context.account !== savesAccount()) return;
  await refuseFor(context, addSave(context.templateId, {kind: 'question', ...question, updates}), error);
}

/**
 * What was refused waits for the person in the row of its question or section. Once the list lacks that row
 * nobody can settle it there: it is forgotten, and a message says so. An edit on its way gets its own answer.
 */
export function useForgetDeleted(templateId: string, isListed: TemplateConfigCaches['isListed']): void {
  const saves = useFieldSaveList(templateId);
  const questions = useRefusedQuestions(templateId);
  // After every render: a new list, or a new refusal, is one.
  useEffect(() => {
    const gone = [
      ...saves
        .filter(({status}) => status === 'failed')
        .map(({rowId, label}) => ({rowId, message: notSaved(label, t('templateConfig', 'questionGone'))})),
      ...questions.map(({sectionId, label}) => ({
        rowId: sectionId,
        message: t('templateConfig', 'questionNotAdded')
          .replace('{{field}}', label)
          .replace('{{reason}}', t('templateConfig', 'sectionGone')),
      })),
    ].filter(({rowId}) => !isListed(rowId));
    if (gone.length === 0) return;
    for (const message of new Set(gone.map((one) => one.message))) toast.error(message);
    forgetSavesOf(templateId, new Set(gone.map(({rowId}) => rowId)));
  });
}

export interface FieldSaves {
  saves: readonly FieldSave[];
  /** The edits of one choice, in order; the first one refused stops the rest. True once all are held. */
  save: (edits: readonly (EditedRow & {updates: ExtractionFieldUpdate})[]) => Promise<boolean>;
  saveSection: (section: EditedRow, updates: UpdateSectionChanges) => Promise<boolean>;
  retry: (save: FieldSave) => void;
  /** Gives up a refused edit, with what was refused in the same choice: the rows show what the server holds. */
  undo: (save: FieldSave) => void;
}

export function useFieldSaves(projectId: string, templateId: string): FieldSaves {
  const {confirmStructure, readStructure, invalidateStructure, isListed} = useTemplateConfigCaches(projectId, templateId);
  const saves = useFieldSaveList(templateId);
  const questions = useRefusedQuestions(templateId);
  const [account] = useState(savesAccount);
  const context = {projectId, templateId, account, confirmStructure, invalidateStructure, isListed};
  const keepAndSend = async (made: readonly RowEdit[]) => {
    // A control that goes with its deleted question saves what it held: there is nothing left to save it to.
    const edits = made.filter(({rowId}) => isListed(rowId));
    if (account !== savesAccount() || edits.length === 0) return false;
    const choice = lastId + 1;
    return sendAll(context, edits.map((edit) => addSave(templateId, edit, choice)));
  };
  // A new question whose answer was lost is in the list after all: nothing is left to send again, and
  // what was typed for it goes to it, once its row is left. After every render: a new list is one.
  useEffect(() => {
    for (const {clientKey, requestId, label, firstLabel, changes} of questions) {
      const rowId = requestId && questionMadeBy(templateId, requestId);
      if (!rowId || !hasRow(readStructure() ?? [], rowId)) continue;
      if (document.activeElement?.closest(`[data-refused-question="${clientKey}"]`)) continue;
      dropRefusedQuestion(templateId, clientKey);
      settleUnanswered(requestId);
      const name = label.trim() || firstLabel;
      const updates = name === firstLabel ? changes : {...changes, label: name};
      if (Object.keys(updates).length > 0) void keepAndSend([{kind: 'question', rowId, label: name, updates}]);
    }
  });
  return {
    saves,
    save: (edits) => keepAndSend(edits.map((edit) => ({kind: 'question' as const, ...edit}))),
    saveSection: (section, updates) => keepAndSend([{kind: 'section', ...section, updates}]),
    retry: ({choice}) => {
      // The newest again: it goes behind what was typed since.
      const again = refusedOf(templateId, choice).map((save): FieldSave => ({...save, status: 'saving', reason: null}));
      const ids = new Set(again.map(({id}) => id));
      setFieldSaves(templateId, [...fieldSaves(templateId).filter(({id}) => !ids.has(id)), ...again]);
      void sendAll(context, again);
    },
    undo: ({choice}) => {
      const refused = refusedOf(templateId, choice);
      setFieldSaves(templateId, fieldSaves(templateId).filter((save) => !refused.includes(save)));
    },
  };
}
