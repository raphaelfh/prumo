import { describe, it, expect, vi } from 'vitest';
import { buildTransition, type BuildTransitionArgs } from '@/lib/runs/buildTransition';
import { extraction, qa } from '@/lib/copy';
import { runs } from '@/lib/copy/runs';

const noop = () => {};
const OWN = { isReady: false, hasAnswers: false, left: 0, toKeep: 0 };
const SETTLED = { nothingRecorded: false, conflictCount: 0, requiredGapCount: 0 };

const makeArgs = (overrides: Partial<BuildTransitionArgs> = {}): BuildTransitionArgs => ({
  kind: 'extraction',
  stage: 'extract',
  canResolveConflicts: false,
  canReview: true,
  others: null,
  own: OWN,
  readyCount: 0,
  consensus: SETTLED,
  onFinish: noop,
  onStartConsensus: noop,
  onApproveFinalize: noop,
  onFinishBlocked: noop,
  onApproveBlocked: noop,
  ...overrides,
});

describe.each(['extraction', 'qa'] as const)('buildTransition, the shared machine (%s)', (kind) => {
  const build = (overrides: Partial<BuildTransitionArgs>) => buildTransition(makeArgs({ kind, ...overrides }));

  it.each(['finalized', 'pending', 'cancelled', null] as const)('stage %s has no primary action', (stage) => {
    expect(build({ stage, canResolveConflicts: true })).toBeNull();
  });

  it('whoever fills the form finishes it', () => {
    const onFinish = vi.fn();
    const r = build({ onFinish });
    expect(r).toMatchObject({ to: 'consensus', tooltip: runs.finishTooltip, gate: { ok: true } });
    expect(r!.label).toBe(kind === 'qa' ? qa.runHeaderFinishAssessment : extraction.runHeaderFinishExtraction);
    expect(r!.onAdvance).toBe(onFinish);
  });

  it('once finished, says so and that the answers can still change', () => {
    const r = build({ own: { ...OWN, isReady: true } });
    expect(r!.label).toBe(kind === 'qa' ? qa.runHeaderAssessmentFinished : extraction.runHeaderExtractionFinished);
    expect(r).toMatchObject({ tooltip: runs.finishedTooltip });
  });

  it('a viewer has no primary action: the server refuses Mark ready', () => {
    expect(build({ canReview: false })).toBeNull();
    expect(build({ stage: 'consensus' })).toBeNull();
  });

  describe('an arbitrator who may also fill the form', () => {
    const arbitrator = (overrides: Partial<BuildTransitionArgs>) => build({ canResolveConflicts: true, ...overrides })!.label;
    const finish = kind === 'qa' ? qa.runHeaderFinishAssessment : extraction.runHeaderFinishExtraction;

    it('finishes their own work first', () => {
      expect(arbitrator({ own: { ...OWN, hasAnswers: true }, readyCount: 1 })).toBe(finish);
    });
    it('is not sent to start consensus while nobody finished', () => {
      expect(arbitrator({ readyCount: 0 })).toBe(finish);
    });
    it('starts consensus once their own work is finished', () => {
      expect(arbitrator({ own: { ...OWN, isReady: true, hasAnswers: true }, readyCount: 1 })).toBe(extraction.runHeaderStartConsensus);
    });
    it('starts consensus when others finished and they answered nothing', () => {
      const onStartConsensus = vi.fn();
      const r = build({ canResolveConflicts: true, readyCount: 2, onStartConsensus });
      expect(r).toMatchObject({ label: extraction.runHeaderStartConsensus, gate: { ok: true } });
      expect(r!.onAdvance).toBe(onStartConsensus);
    });
    it('compares what somebody who left had answered, even with an empty form of their own', () => {
      for (const own of [OWN, { ...OWN, hasAnswers: true, left: 3 }, { ...OWN, isReady: true }]) {
        expect(arbitrator({ others: 'left', own })).toBe(extraction.runHeaderStartConsensus);
      }
    });
    it('without the reviewer capability, only starts consensus', () => {
      expect(arbitrator({ canReview: false })).toBe(extraction.runHeaderStartConsensus);
    });
  });

  it('settled consensus can be published', () => {
    const onApproveFinalize = vi.fn();
    // Their own form is empty: what counts is the run.
    const r = build({ stage: 'consensus', canResolveConflicts: true, own: { ...OWN, left: 9 }, onApproveFinalize });
    expect(r).toMatchObject({ to: 'finalized', label: extraction.configPublishButton, gate: { ok: true } });
    expect(r!.onAdvance).toBe(onApproveFinalize);
  });

  it('with answers that differ, the click says the same reason as the tooltip', () => {
    const onApproveBlocked = vi.fn();
    const onApproveFinalize = vi.fn();
    const r = build({
      stage: 'consensus',
      canResolveConflicts: true,
      consensus: { ...SETTLED, conflictCount: 2 },
      onApproveBlocked,
      onApproveFinalize,
    });
    const reason = runs.approveConflicts.replace('{{count}}', '2');
    expect(r!.gate).toEqual({ ok: false, reason });
    void r!.onAdvance();
    expect(onApproveBlocked).toHaveBeenCalledWith(reason);
    expect(onApproveFinalize).not.toHaveBeenCalled();
  });

  it('with nothing recorded, the reason names the way out', () => {
    const r = build({
      stage: 'consensus',
      canResolveConflicts: true,
      consensus: { nothingRecorded: true, conflictCount: 0, requiredGapCount: 3 },
    });
    expect(r!.gate).toEqual({ ok: false, reason: runs.approveNothingRecorded });
  });

  it('names what is owed, next to the answers that differ', () => {
    const r = build({
      stage: 'consensus',
      canResolveConflicts: true,
      consensus: { ...SETTLED, conflictCount: 1, requiredGapCount: 3 },
    });
    const owed = (kind === 'qa' ? qa.approveReasonsOwed : extraction.approveRequiredGaps).replace('{{count}}', '3');
    expect(r!.gate).toEqual({ ok: false, reason: `${runs.approveConflicts.replace('{{count}}', '1')} ${owed}` });
  });
});

it('Finish waits for the required fields, and the click goes to the next one', () => {
  const onFinishBlocked = vi.fn();
  const r = buildTransition(makeArgs({ own: { ...OWN, hasAnswers: true, left: 27 }, onFinishBlocked }));
  expect(r!.gate).toEqual({ ok: false, reason: runs.finishBlocked.replace('{{count}}', '27') });
  expect(r!.onAdvance).toBe(onFinishBlocked);
});

it.each(['extraction', 'qa'] as const)('alone, Finish publishes too, and nothing starts a consensus (%s)', (kind) => {
  const onFinish = vi.fn();
  for (const isReady of [false, true]) {
    const r = buildTransition(makeArgs({ kind, others: 'none', canResolveConflicts: true, own: { ...OWN, isReady, hasAnswers: true }, readyCount: 1, onFinish }));
    expect(r).toMatchObject({ label: runs.finishAndPublish, tooltip: runs.finishAndPublishTooltip, gate: { ok: true } });
    expect(r!.onAdvance).toBe(onFinish);
  }
});
