/**
 * Immediate-commit write path for the inspector's section pane (B-8 T6).
 *
 * One PATCH through the typed endpoint, grid + Draft chip caches
 * refreshed on success (a section edit is a draft edit — Publish owns
 * versioning, and waits for it: `trackTemplateWrite`). A refusal (the D5
 * many→one rule, somebody else editing) is a whole sentence already
 * (`TemplateWriteRefusal`), so it shows as it is.
 */
import {useMutation} from '@tanstack/react-query';
import {toast} from 'sonner';

import {useTemplateConfigCaches} from '@/hooks/extraction/useTemplateRepublish';
import {t} from '@/lib/copy';
import {withSectionChange} from '@/lib/extraction/structureRows';
import {TemplateWriteRefusal} from '@/services/templateRefusals';
import {updateSection, type UpdateSectionChanges} from '@/services/templateService';
import {trackTemplateWrite} from '@/stores/templateSaves';

interface UpdateArgs {
  sectionId: string;
  changes: UpdateSectionChanges;
}

export function useUpdateTemplateSection(
  projectId: string | undefined,
  templateId: string | undefined,
) {
  const {confirmStructure, invalidateStructure} = useTemplateConfigCaches(projectId, templateId);

  return useMutation<void, Error, UpdateArgs>({
    mutationFn: async ({sectionId, changes}) => {
      if (!projectId || !templateId) {
        throw new Error('projectId and templateId are required');
      }
      const result = await trackTemplateWrite(templateId, () =>
        updateSection(projectId, templateId, sectionId, changes),
      );
      if (!result.ok) throw result.error;
      const {label, description, cardinality, entry_label} = result.data;
      await confirmStructure((rows) =>
        withSectionChange(rows, sectionId, {label, description, cardinality, entry_label}),
      );
    },
    onSuccess: () => {
      toast.success(t('templateConfig', 'sectionUpdatedSuccess'));
      void invalidateStructure();
    },
    onError: (error) => {
      console.error('[useUpdateTemplateSection]', error);
      // Who is editing may have changed: the bar says it, and offers *Take over*.
      void invalidateStructure();
      if (error instanceof TemplateWriteRefusal) {
        toast.error(error.message);
        return;
      }
      toast.error(`${t('templateConfig', 'errors_updateSection')}: ${error.message}`);
    },
  });
}
