/**
 * Was the AI not asked this question? Told from the run view alone: the run
 * holds AI answers, and none for this coordinate. The suggestions are another
 * request, so while they load, or where they failed to, their absence says nothing.
 */
import type {RunViewResponse} from '@/hooks/runs/types';
import type {Coord} from '@/lib/runs/coord';

export function aiNotRunOn(proposals: RunViewResponse['proposals'] | undefined, {instanceId, fieldId}: Coord): boolean {
  const fromAi = (proposals ?? []).filter(proposal => proposal.source === 'ai');
  return fromAi.length > 0 && !fromAi.some(proposal => proposal.instance_id === instanceId && proposal.field_id === fieldId);
}
