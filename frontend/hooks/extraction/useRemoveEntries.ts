/**
 * Removing entries of a repeating section from the run form: one, or several.
 *
 * Sibling of `useAddEntry`. Both go through `DELETE /extraction/instances`,
 * which checks the whole set before it touches a row: an entry takes its
 * sub-sections and every answer in it along.
 *
 * Who may: a manager, any entry. Anybody else, an entry they added and nobody
 * else has answered in. The browser knows only who added it. A refusal for an
 * own entry tells that somebody else worked in it, never who or what.
 */
import {useState} from 'react';
import {toast} from 'sonner';

import {deleteEntries} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {DEFAULT_ENTRY_NOUN} from '@/lib/extraction/entryKey';
import {isValueEmpty} from '@/lib/extraction/valueSemantics';
import {parseCoordKey} from '@/lib/runs/coord';
import type {RemoveEntryDialogProps} from '@/components/extraction/entries/RemoveEntryDialog';
import type {ExtractionEntityTypeWithFields, ExtractionInstance} from '@/types/extraction';

interface UseRemoveEntriesArgs {
  projectId: string | undefined;
  articleId: string | undefined;
  templateId: string | undefined;
  entityTypes: ExtractionEntityTypeWithFields[];
  instances: ExtractionInstance[];
  /** This person's answers, keyed by `coordKey`. */
  values: Record<string, unknown>;
  currentUserId: string;
  isManager: boolean;
  /** Told before the removal, so the form does not blame somebody else for it. Call the result when it was refused. */
  onRemoving: (instanceIds: string[]) => () => void;
  /** Re-derives the instances after a removal (the run view refetch). */
  onRemoved: () => Promise<unknown>;
}

/** The one place a refusal becomes a sentence. */
function refusal(error: unknown): string {
  console.error('[useRemoveEntries] removal failed:', error);
  const message = error instanceof Error ? error.message : '';
  // A finalized revision published this entry (migration 0040 pins it).
  if (message.includes('extraction_published_states')) return t('pages', 'extractionScreenInstancePinned');
  return message || t('extraction', 'removeEntryError');
}

export function useRemoveEntries(args: UseRemoveEntriesArgs) {
  const {projectId, articleId, templateId, entityTypes, instances, values, currentUserId, isManager, onRemoving, onRemoved} = args;
  const [openId, setOpenId] = useState<string | null>(null);

  /** Null when it worked, else the sentence to show. */
  const remove = async (instanceIds: string[]): Promise<string | null> => {
    if (!projectId || !articleId || !templateId || instanceIds.length === 0) return null;
    const stillThere = onRemoving(instanceIds);
    const failed = await deleteEntries({projectId, articleId, templateId, instanceIds}).then(() => null, refusal);
    if (failed !== null) {
      stillThere();
      return failed;
    }
    await onRemoved();
    toast.success(t('extraction', 'removeEntryDone'));
    return null;
  };

  const entry = instances.find((i) => i.id === openId);
  const subtree = new Set(entry ? [entry.id] : []);
  // Parents come before their children in the run view's order.
  for (const i of instances) {
    if (i.parent_instance_id && subtree.has(i.parent_instance_id)) subtree.add(i.id);
  }

  const dialog: RemoveEntryDialogProps = {
    open: entry !== undefined,
    entryName: entry?.label ?? '',
    entryLabel: entityTypes.find((et) => et.id === entry?.entity_type_id)?.entry_label ?? DEFAULT_ENTRY_NOUN,
    ownAnswers: Object.entries(values).filter(
      ([key, value]) => subtree.has(parseCoordKey(key).instanceId) && !isValueEmpty(value),
    ).length,
    othersToo: isManager,
    onConfirm: async () => {
      const failed = await remove(openId ? [openId] : []);
      if (failed === null) setOpenId(null);
      return failed;
    },
    onCancel: () => setOpenId(null),
  };

  return {
    /** Opens the question, or says why this person cannot remove the entry. */
    askRemove: (instanceId: string): void => {
      const mine = instances.find((i) => i.id === instanceId)?.created_by === currentUserId;
      if (isManager || mine) setOpenId(instanceId);
      else toast.info(t('extraction', 'removeEntryAskManager'));
    },
    dialog,
    /** Several at once: a manager's tool, so absent for anybody else. */
    removeSelected: isManager
      ? async (instanceIds: string[]): Promise<void> => {
          const failed = await remove(instanceIds);
          if (failed !== null) toast.error(failed);
        }
      : undefined,
  };
}
