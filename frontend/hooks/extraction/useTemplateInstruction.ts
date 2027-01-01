import type {Dispatch, SetStateAction} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';

import {t} from '@/lib/copy';
import {
  templateConfigStatusKeys,
  templateInstructionKeys,
} from '@/lib/query-keys/extraction';
import {
  getTemplateInstruction,
  updateTemplateInstruction,
  type TemplateInstructionRead,
  type UpdateTemplateInstructionResponse,
} from '@/services/templateInstructionService';
import type {SaveOutcome} from '@/stores/leaveGuard';

export function useTemplateInstruction(projectId: string, templateId: string) {
  return useQuery<TemplateInstructionRead, Error>({
    queryKey: templateInstructionKeys.byTemplate(projectId, templateId),
    queryFn: () => getTemplateInstruction(projectId, templateId),
    enabled: Boolean(projectId && templateId),
  });
}

export function useUpdateTemplateInstruction(projectId: string, templateId: string) {
  const queryClient = useQueryClient();
  return useMutation<UpdateTemplateInstructionResponse, Error, string | null>({
    mutationFn: (value) => updateTemplateInstruction(projectId, templateId, value),
    onSuccess: async () => {
      // B-4: the PUT stages a draft edit — nothing re-pins, so the runs
      // cache stays put; only our own read and the Draft chip refresh.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: templateInstructionKeys.byTemplate(projectId, templateId),
        }),
        queryClient.invalidateQueries({
          queryKey: templateConfigStatusKeys.byTemplate(projectId, templateId),
        }),
      ]);
    },
    // A refused save (another manager holds the draft lock) means the chip
    // is stale: refresh it so it names who is editing.
    onError: () =>
      queryClient.invalidateQueries({
        queryKey: templateConfigStatusKeys.byTemplate(projectId, templateId),
      }),
  });
}

/** The host's setter for its draft: `null` is no draft. */
export type SetInstructionDraft = Dispatch<SetStateAction<string | null>>;

/**
 * Saves the host's draft, from the editor's own button and from *Save and leave*. Only success clears
 * the draft, and only while it is what was sent: the editor stays open, and what was typed since is a
 * draft over the saved text. A refusal says the server's message (e.g. who holds the draft lock) after the base copy.
 */
export function useSaveInstructionDraft(
  projectId: string,
  templateId: string,
  onDraftChange: SetInstructionDraft,
) {
  const queryClient = useQueryClient();
  const update = useUpdateTemplateInstruction(projectId, templateId);
  const save = (draft: string): Promise<SaveOutcome> =>
    update.mutateAsync(draft.trim() === '' ? null : draft).then(
      () => {
        toast.success(t('extraction', 'instructionSavedToast'));
        onDraftChange((now) => (now === draft ? null : now));
        return 'saved';
      },
      (error: Error) => {
        const base = t('extraction', 'errors_saveInstruction');
        toast.error(error.message ? `${base}: ${error.message}` : base);
        // Taken back to the saved text meanwhile: no draft after all.
        const stored = queryClient.getQueryData<TemplateInstructionRead>(
          templateInstructionKeys.byTemplate(projectId, templateId),
        );
        onDraftChange((now) => (stored && now === (stored.llm_template_instruction ?? '') ? null : now));
        return 'failed';
      },
    );
  return {save, saving: update.isPending};
}
