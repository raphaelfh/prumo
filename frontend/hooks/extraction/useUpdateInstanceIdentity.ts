/**
 * Rename / re-key one entry of a repeating section (identity spec §7 keeps
 * merge out; this is the one identity edit a reviewer makes).
 *
 * One PATCH through the typed endpoint; on success the run view is
 * invalidated so the label and the identity the form shows come back from
 * the server (instances are derived from the run view, not read directly).
 * A refusal is said in the dialog, which stays open with what was typed.
 */
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';

import {runsKeys} from '@/hooks/runs/types';
import {
  updateInstanceIdentity,
  type InstanceIdentityUpdateRequest,
  type InstanceIdentityUpdateResponse,
} from '@/integrations/api/client';
import {t} from '@/lib/copy';

export interface UpdateInstanceIdentityArgs {
  instanceId: string;
  body: InstanceIdentityUpdateRequest;
}

export function useUpdateInstanceIdentity(runId: string | null | undefined) {
  const queryClient = useQueryClient();

  return useMutation<InstanceIdentityUpdateResponse, Error, UpdateInstanceIdentityArgs>({
    mutationFn: ({instanceId, body}) => updateInstanceIdentity(instanceId, body),
    onSuccess: ({label}) => {
      toast.success(t('extraction', 'entryRenamed').replace('{{name}}', () => label));
      if (runId) void queryClient.invalidateQueries({queryKey: runsKeys.detail(runId)});
    },
    onError: (error) => console.error('[useUpdateInstanceIdentity]', error),
  });
}
