import { describe, expect, it } from 'vitest';
import { chipFigure, chipState, stageNodeStates } from '@/components/runs/header/stage';
import { makeRunHeaderValue } from './_headerTestUtils';
import type { RunHeaderValue } from '../RunHeaderContext';

describe('stageNodeStates (3-node user-facing model)', () => {
  it('maps extract to the current Extract node', () => {
    for (const s of ['extract'] as const) {
      const nodes = stageNodeStates(s);
      expect(nodes.map((n) => [n.key, n.state])).toEqual([
        ['extract', 'current'],
        ['consensus', 'future'],
        ['finalized', 'future'],
      ]);
    }
  });
  it('marks Extract done and Consensus current at consensus', () => {
    expect(stageNodeStates('consensus').map((n) => n.state)).toEqual([
      'done', 'current', 'future',
    ]);
  });
  it('marks Extract + Consensus done and Finalized current at finalized', () => {
    expect(stageNodeStates('finalized').map((n) => n.state)).toEqual([
      'done', 'done', 'current',
    ]);
  });
  it('renders no current node for pending/null — the run is not editable yet', () => {
    for (const s of ['pending', null] as const) {
      const nodes = stageNodeStates(s);
      expect(nodes.every((n) => n.state === 'future')).toBe(true);
    }
  });
  it('marks every node cancelled when the run is cancelled', () => {
    expect(stageNodeStates('cancelled').every((n) => n.state === 'cancelled')).toBe(true);
    expect(stageNodeStates('cancelled').map((n) => n.key)).toEqual([
      'extract', 'consensus', 'finalized',
    ]);
  });
});

describe('chipState', () => {
  it('maps stages to chip states, pending-truthful', () => {
    expect(chipState(null)).toBe('pending');
    expect(chipState('pending')).toBe('pending');
    expect(chipState('extract')).toBe('extract');
    expect(chipState('consensus')).toBe('consensus');
    expect(chipState('finalized')).toBe('finalized');
    expect(chipState('cancelled')).toBe('cancelled');
  });
});

describe('chipFigure', () => {
  // To resolve = the 4 that differ and 2 required ones nobody filled.
  const REVIEWERS = { count: 2, expected: 2, answered: null, unresolved: 4, toResolve: 6, ready: 2 };
  // Every datum present: a missing figure is then the rule's doing, not the data's.
  const figure = (overrides: Partial<RunHeaderValue>) =>
    chipFigure(
      makeRunHeaderValue({
        progress: { completed: 21, total: 33 },
        reviewers: REVIEWERS,
        ...overrides,
      }),
    );

  it('reviewer in extract: the required fields filled', () => {
    expect(figure({ role: 'reviewer', stage: 'extract' })).toEqual({ kind: 'required', done: 21, total: 33 });
  });

  it.each(['manager', 'consensus'] as const)('%s: ready reviewers in extract, unresolved fields in consensus', (role) => {
    expect(figure({ role, stage: 'extract' })).toEqual({ kind: 'ready', done: 2, total: 2 });
    expect(figure({ role, stage: 'consensus' })).toEqual({ kind: 'toResolve', count: 6 });
  });

  it.each(['viewer', undefined] as const)('role %s: no figure in any stage', (role) => {
    for (const stage of ['extract', 'consensus'] as const) expect(figure({ role, stage })).toBeNull();
  });

  it('a reviewer in consensus gets none, whatever the data says', () => {
    expect(figure({ role: 'reviewer', stage: 'consensus' })).toBeNull();
  });

  it('counts not known yet give none', () => {
    const noProgress = { completed: 0, total: 0 };
    expect(figure({ role: 'reviewer', progress: noProgress })).toBeNull();
    // A manager's own form is not the figure that stands in for the ready count.
    expect(figure({ role: 'manager', reviewers: { count: 2, expected: 2, answered: null, unresolved: 0, toResolve: 0 } })).toBeNull();
    expect(figure({ role: 'manager', reviewers: { ...REVIEWERS, ready: 0, expected: 0 } })).toBeNull();
  });

  it('quality assessment in extract gives none', () => {
    const qa = {
      kind: 'qa' as const,
      progress: { completed: 0, total: 0 },
      reviewers: { count: 2, expected: 2, answered: null, unresolved: 1, toResolve: 1 },
    };
    expect(figure({ ...qa, role: 'reviewer' })).toBeNull();
    expect(figure({ ...qa, role: 'manager' })).toBeNull();
  });

  it('consensus with nothing left gives none', () => {
    expect(figure({ role: 'manager', stage: 'consensus', reviewers: { ...REVIEWERS, unresolved: 0, toResolve: 0 } })).toBeNull();
  });

  it.each(['pending', 'finalized', 'cancelled', null] as const)('stage %s gives none', (stage) => {
    expect(figure({ role: 'reviewer', stage })).toBeNull();
    expect(figure({ role: 'manager', stage })).toBeNull();
  });
});
