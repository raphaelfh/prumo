/** The autosave queue under test, writing through a plain decision POST. */
import { apiClient } from '@/integrations/api';
import { useAutoSaveProposals } from '@/hooks/runs/useAutoSaveProposals';
import type { WriteProposalParams } from '@/services/extractionRunService';

/**
 * The queue's injected writer, as a plain ``edit`` decision POST: the queue is
 * under test here, not the guarded writer ``useRunValues`` supplies (its own
 * suite covers that one).
 */
const postEdit = async (p: WriteProposalParams): Promise<string | null> => {
  await apiClient(`/api/v1/runs/${p.runId}/decisions`, {
    method: 'POST',
    keepalive: true,
    body: {
      instance_id: p.instanceId,
      field_id: p.fieldId,
      decision: 'edit',
      value: p.absentReason ? { value: p.normalizedValue, absent_reason: p.absentReason } : { value: p.normalizedValue },
    },
  });
  return null;
};

/** The queue's props as these tests vary them; the writer is always ``postEdit``. */
export type QueueProps = Omit<Parameters<typeof useAutoSaveProposals>[0], 'writeValue'>;
export const useQueue = (props: QueueProps) => useAutoSaveProposals({ ...props, writeValue: postEdit });

export const DECISION_RESPONSE = {
  id: 'd-1',
  run_id: 'run-1',
  instance_id: 'inst-1',
  field_id: 'field-1',
  decision: 'edit',
  proposal_record_id: null,
  value: { value: 'hello' },
  rationale: null,
  created_at: '2026-04-28T00:00:00Z',
};
