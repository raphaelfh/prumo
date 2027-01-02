/**
 * Dedicated delete path for the editor-hosted DeleteFieldConfirm (B-5
 * Task 7): a small single-write mutation, no per-mount permission/field fetches for state
 * the panel already has. B-4: a delete is a draft edit — nothing republishes; on
 * success the grid + Draft chip caches refresh. Permission gating is the
 * Configuration tab (manager-only) plus RLS on the write.
 *
 * A refusal (answers recorded, somebody else editing) is a whole sentence
 * already (`TemplateWriteRefusal`), so it shows as it is.
 */
import {useMutation} from '@tanstack/react-query';
import {toast} from 'sonner';

import {deleteRows} from '@/hooks/extraction/useFieldSaves';
import {useTemplateConfigCaches} from '@/hooks/extraction/useTemplateRepublish';
import {t} from '@/lib/copy';
import {deleteField} from '@/services/extractionFieldService';
import {TemplateWriteRefusal} from '@/services/templateRefusals';

interface DeleteArgs {
  fieldId: string;
}

export function useDeleteTemplateField(
  projectId: string | undefined,
  templateId: string | undefined,
) {
  const caches = useTemplateConfigCaches(projectId, templateId);
  const {invalidateStructure} = caches;

  return useMutation<void, Error, DeleteArgs>({
    mutationFn: async ({fieldId}) => {
      if (!projectId || !templateId) {
        throw new Error('projectId and templateId are required');
      }
      const result = await deleteRows({templateId, ...caches}, fieldId, () =>
        deleteField(projectId, templateId, fieldId),
      );
      if (!result.ok) throw result.error;
    },
    onSuccess: () => {
      toast.success(t('extraction', 'fieldRemovedSuccess'));
      void invalidateStructure();
    },
    onError: (error) => {
      console.error('[useDeleteTemplateField]', error);
      // Who is editing may have changed: the bar says it, and offers *Take over*.
      void invalidateStructure();
      if (error instanceof TemplateWriteRefusal) {
        toast.error(error.message);
        return;
      }
      toast.error(`${t('extraction', 'errors_removeField')}: ${error.message}`);
    },
  });
}
