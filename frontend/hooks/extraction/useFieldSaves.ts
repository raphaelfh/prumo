/**
 * The one write path of a question's details: every cell of the grid and every
 * control of the details pane saves through here the moment it is left.
 *
 * Saves run one at a time, in the order they were made. An edit shows at once
 * (`withFieldSaves`) and stays until the server holds it AND the list was read
 * again, so a value never jumps back. A refused edit stays too, named in a
 * message, until the person tries again, undoes it or writes over it.
 *
 * Edits are draft edits: nothing here publishes.
 */
import {toast} from 'sonner';

import {useTemplateConfigCaches} from '@/hooks/extraction/useTemplateRepublish';
import {t} from '@/lib/copy';
import {updateField} from '@/services/extractionFieldService';
import {
  fieldSaves,
  setFieldSaves,
  trackTemplateWrite,
  useFieldSaveList,
  type FieldSave,
} from '@/stores/templateSaves';
import type {ExtractionFieldUpdate} from '@/types/extraction';

interface SaveContext {
  projectId: string;
  templateId: string;
  invalidateStructure: () => Promise<void>;
}

/** The question an edit belongs to. */
export type EditedField = Pick<FieldSave, 'fieldId' | 'label'>;

let queue: Promise<unknown> = Promise.resolve();
let lastId = 0;

/** What is left of a refused edit once `updates` writes over part of it. */
function withoutRewritten(save: FieldSave, updates: ExtractionFieldUpdate): FieldSave | null {
  // A change of type takes the options and units with it: it goes whole.
  if ('field_type' in updates && 'field_type' in save.updates) return null;
  const left = Object.entries(save.updates).filter(([column]) => !(column in updates));
  return left.length === 0 ? null : {...save, updates: Object.fromEntries(left)};
}

function addSave(templateId: string, field: EditedField, updates: ExtractionFieldUpdate): FieldSave {
  lastId += 1;
  const save: FieldSave = {id: lastId, ...field, updates, status: 'saving', reason: null};
  const earlier = fieldSaves(templateId).flatMap((other) =>
    other.fieldId === field.fieldId && other.status === 'failed'
      ? (withoutRewritten(other, updates) ?? [])
      : other,
  );
  setFieldSaves(templateId, [...earlier, save]);
  return save;
}

const mark = (templateId: string, id: number, change: Partial<FieldSave>): void =>
  setFieldSaves(
    templateId,
    fieldSaves(templateId).map((save) => (save.id === id ? {...save, ...change} : save)),
  );

/** Reads the list again after the last save of a run, then lets go of what it now shows. */
async function settle({templateId, invalidateStructure}: SaveContext): Promise<void> {
  if (fieldSaves(templateId).some((save) => save.status === 'saving')) return;
  const held = new Set(
    fieldSaves(templateId).filter((save) => save.status === 'saved').map((save) => save.id),
  );
  await invalidateStructure();
  setFieldSaves(templateId, fieldSaves(templateId).filter((save) => !held.has(save.id)));
}

/** Resolves true once the server holds the edit. */
function send(context: SaveContext, save: FieldSave): Promise<boolean> {
  const {projectId, templateId} = context;
  const sent = trackTemplateWrite(templateId, async () => {
    await queue;
    const result = await updateField(projectId, templateId, save.fieldId, save.updates);
    if (result.ok) {
      mark(templateId, save.id, {status: 'saved'});
      return true;
    }
    refuse(templateId, save, result.error.message);
    return false;
  });
  queue = sent;
  void sent.then(() => settle(context));
  return sent;
}

function refuse(templateId: string, save: FieldSave, reason: string): void {
  mark(templateId, save.id, {status: 'failed', reason});
  toast.error(
    t('templateConfig', 'changeNotSaved')
      .replace('{{field}}', save.label)
      .replace('{{reason}}', reason),
  );
}

/** Keeps an edit another path could not save (a new question's, by the insert queue). */
export function keepRefusedEdit(
  templateId: string,
  field: EditedField,
  updates: ExtractionFieldUpdate,
  reason: string,
): void {
  refuse(templateId, addSave(templateId, field, updates), reason);
}

export interface FieldSaves {
  saves: readonly FieldSave[];
  save: (field: EditedField, updates: ExtractionFieldUpdate) => Promise<boolean>;
  retry: (save: FieldSave) => void;
  /** Gives up a refused edit: the question shows what the server holds. */
  undo: (save: FieldSave) => void;
}

export function useFieldSaves(projectId: string, templateId: string): FieldSaves {
  const {invalidateStructure} = useTemplateConfigCaches(projectId, templateId);
  const saves = useFieldSaveList(templateId);
  const context = {projectId, templateId, invalidateStructure};
  return {
    saves,
    save: (field, updates) => send(context, addSave(templateId, field, updates)),
    retry: (save) => {
      mark(templateId, save.id, {status: 'saving', reason: null});
      void send(context, save);
    },
    undo: (save) =>
      setFieldSaves(templateId, fieldSaves(templateId).filter((other) => other.id !== save.id)),
  };
}
