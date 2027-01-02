/**
 * The one write path of a question's and a section's details: every cell of the grid and every
 * control of the details pane saves through here the moment it is left.
 *
 * Saves run one at a time, in the order they were made. An edit shows at once
 * (`withFieldSaves`) and stays until the list holds it: what the server took is
 * written into the list, so a read that fails afterwards takes nothing away. A
 * refused edit stays too, named in a message, until the person tries again,
 * undoes it or writes over it.
 *
 * Edits are draft edits: nothing here publishes.
 */
import {useState} from 'react';
import {toast} from 'sonner';

import {
  useTemplateConfigCaches,
  type TemplateConfigCaches,
} from '@/hooks/extraction/useTemplateRepublish';
import {t} from '@/lib/copy';
import {withFieldChange, withSectionChange} from '@/lib/extraction/structureRows';
import {updateField} from '@/services/extractionFieldService';
import {updateSection, type UpdateSectionChanges} from '@/services/templateService';
import {
  fieldSaves,
  savesAccount,
  setFieldSaves,
  trackTemplateWrite,
  useFieldSaveList,
  type FieldSave,
  type RowEdit,
} from '@/stores/templateSaves';
import type {ExtractionFieldUpdate} from '@/types/extraction';

interface SaveContext extends Pick<TemplateConfigCaches, 'confirmStructure' | 'invalidateStructure'> {
  projectId: string;
  templateId: string;
  /** Whose form this is (`savesAccount`): nothing typed in it is sent or kept for another person. */
  account: number;
}

/** The question or section an edit belongs to. */
export type EditedRow = Pick<RowEdit, 'rowId' | 'label'>;

let queue: Promise<unknown> = Promise.resolve();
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

function addSave(templateId: string, edit: RowEdit): FieldSave {
  lastId += 1;
  const save: FieldSave = {id: lastId, ...edit, status: 'saving', reason: null};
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

/** Resolves true once the server holds the edit. */
function send(context: SaveContext, save: FieldSave): Promise<boolean> {
  const {templateId, account, confirmStructure} = context;
  const sent = trackTemplateWrite(templateId, async () => {
    await queue;
    if (account !== savesAccount()) return false;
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
    refuse(templateId, save, result.error.message);
    return false;
  });
  queue = sent;
  void sent.then(() => settle(context));
  return sent;
}

function refuse(templateId: string, {id}: FieldSave, reason: string): void {
  const saves = fieldSaves(templateId);
  const at = saves.findIndex((save) => save.id === id);
  // Forgotten meanwhile: its row was deleted, or its account left.
  if (at < 0) return;
  // What a newer edit already on its way writes over is not worth keeping, nor saying.
  const save = saves
    .slice(at + 1)
    .filter((newer) => newer.rowId === saves[at].rowId)
    .reduce<FieldSave | null>((left, newer) => left && withoutRewritten(left, newer.updates), saves[at]);
  setFieldSaves(
    templateId,
    saves.flatMap((other) => (other.id === id ? (save ? {...save, status: 'failed', reason} : []) : other)),
  );
  if (save === null) return;
  toast.error(
    t('templateConfig', 'changeNotSaved')
      .replace('{{field}}', save.label)
      .replace('{{reason}}', reason),
  );
}

/** Keeps an edit another path could not save (a new question's, by the insert queue). */
export function keepRefusedEdit(
  {templateId, account}: Pick<SaveContext, 'templateId' | 'account'>,
  question: EditedRow,
  updates: ExtractionFieldUpdate,
  reason: string,
): void {
  if (account === savesAccount()) {
    refuse(templateId, addSave(templateId, {kind: 'question', ...question, updates}), reason);
  }
}

export interface FieldSaves {
  saves: readonly FieldSave[];
  save: (question: EditedRow, updates: ExtractionFieldUpdate) => Promise<boolean>;
  saveSection: (section: EditedRow, updates: UpdateSectionChanges) => Promise<boolean>;
  retry: (save: FieldSave) => void;
  /** Gives up a refused edit: the row shows what the server holds. */
  undo: (save: FieldSave) => void;
}

export function useFieldSaves(projectId: string, templateId: string): FieldSaves {
  const {confirmStructure, invalidateStructure} = useTemplateConfigCaches(projectId, templateId);
  const saves = useFieldSaveList(templateId);
  const [account] = useState(savesAccount);
  const context = {projectId, templateId, account, confirmStructure, invalidateStructure};
  const keepAndSend = async (edit: RowEdit) => account === savesAccount() && send(context, addSave(templateId, edit));
  return {
    saves,
    save: (question, updates) => keepAndSend({kind: 'question', ...question, updates}),
    saveSection: (section, updates) => keepAndSend({kind: 'section', ...section, updates}),
    retry: (save) => {
      // The newest again: it goes behind what was typed since.
      const others = fieldSaves(templateId).filter((other) => other.id !== save.id);
      setFieldSaves(templateId, [...others, {...save, status: 'saving', reason: null}]);
      void send(context, save);
    },
    undo: (save) =>
      setFieldSaves(templateId, fieldSaves(templateId).filter((other) => other.id !== save.id)),
  };
}
