import { describe, expect, it } from 'vitest';

import { deriveConsensusResolution } from './reconciliation';

const dec = (coord: string, created_at: string, mode = 'select_existing') => {
  const [instance_id, field_id] = coord.split('_');
  return { id: created_at, instance_id, field_id, created_at, mode };
};

const baseParams = {
  consensusDecisions: [] as ReturnType<typeof dec>[],
  published: new Map<string, unknown>(),
  divergentCoords: new Set<string>(),
  decisionCountByCoord: new Map<string, number>(),
  requiredCoords: [] as string[],
};

describe('deriveConsensusResolution', () => {
  it('a resolved conflict reports status=resolved (resolution wins over bucket)', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      divergentCoords: new Set(['i1_f1']),
      decisionCountByCoord: new Map([['i1_f1', 2]]),
      consensusDecisions: [dec('i1_f1', '2026-01-01T00:00:00Z')],
    });
    expect(v.statusByCoord.get('i1_f1')).toBe('resolved');
    expect(v.resolvedCount).toBe(1);
    expect(v.needsAttentionCount).toBe(0);
  });

  it('newest consensus decision wins per coord', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      divergentCoords: new Set(['i1_f1']),
      decisionCountByCoord: new Map([['i1_f1', 2]]),
      consensusDecisions: [
        dec('i1_f1', '2026-01-01T00:00:00Z', 'select_existing'),
        dec('i1_f1', '2026-01-02T00:00:00Z', 'manual_override'),
      ],
    });
    expect(v.resolvedByCoord.get('i1_f1')!.mode).toBe('manual_override');
  });

  it('a settled question holds the answer that will be published, also when it is the answer of a reviewer', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      published: new Map([['i1_f1', { value: 'Cohort' }]]),
      consensusDecisions: [dec('i1_f1', '2026-01-01T00:00:00Z', 'select_existing')],
    });
    expect(v.resolvedByCoord.get('i1_f1')!.value).toEqual({ value: 'Cohort' });
  });

  it('conflicts and required gaps need attention; an answer by one person is counted apart', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      divergentCoords: new Set(['i1_f1']),
      decisionCountByCoord: new Map([
        ['i1_f1', 2],
        ['i1_f3', 1],
      ]),
      requiredCoords: ['i1_f2'],
    });
    expect(v.statusByCoord.get('i1_f1')).toBe('conflict');
    expect(v.statusByCoord.get('i1_f2')).toBe('required_gap');
    expect(v.statusByCoord.get('i1_f3')).toBe('single_filler');
    expect(v).toMatchObject({ conflictCount: 1, requiredGapCount: 1, needsAttentionCount: 2, singleFillerCount: 1 });
  });

  it('a required coord satisfied only by a published value is no gap', () => {
    // An arbitrator resolves a required field by adopting a peer's value: a
    // PublishedState exists but nothing in the caller's own stream.
    const v = deriveConsensusResolution({
      ...baseParams,
      requiredCoords: ['i1_f2'],
      published: new Map([['i1_f2', { value: 'x' }]]),
    });
    expect(v.requiredGapCount).toBe(0);
  });

  it('a required coord somebody answered is no gap, and a disagreement on it is a conflict', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      requiredCoords: ['i1_f1', 'i1_f2'],
      decisionCountByCoord: new Map([['i1_f1', 2], ['i1_f2', 2]]),
      divergentCoords: new Set(['i1_f1']),
    });
    expect(v).toMatchObject({ conflictCount: 1, requiredGapCount: 0 });
  });

  it('counts every answer given by one person, whoever else takes part', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      decisionCountByCoord: new Map([['i1_f1', 1], ['i1_f2', 1], ['i1_f3', 2]]),
    });
    expect(v.statusByCoord.get('i1_f1')).toBe('single_filler');
    expect(v.singleFillerCount).toBe(2);
  });

  it('full agreement is status=agreed and not needs-attention', () => {
    const v = deriveConsensusResolution({
      ...baseParams,
      decisionCountByCoord: new Map([['i1_f1', 2]]),
    });
    expect(v.statusByCoord.get('i1_f1')).toBe('agreed');
    expect(v.needsAttentionCount).toBe(0);
  });
});
