import {describe, expect, it} from 'vitest';

import {row} from '@/components/screening/__tests__/screening.fixtures';

import {
  applyMatches,
  assignTarget,
  planBatch,
  runPool,
  setSelected,
  toUploadItems,
  type AttachTarget,
  type BatchEntry,
} from './batchAttach';
import type {ReportMatch} from './reportMatch';

const target = (id: string, hasMain = false): AttachTarget => ({articleId: id, title: `Report ${id}`, hasMain});
const entry = (id: string, picked: AttachTarget | null = null): BatchEntry => ({
  id,
  file: new File(['x'], `${id}.pdf`, {type: 'application/pdf'}),
  target: picked,
  selected: picked !== null && !picked.hasMain,
});

describe('planBatch', () => {
  it('gives the first selected file for a target without a MAIN the MAIN role and the rest SUPPLEMENT', () => {
    const plan = planBatch([entry('a', target('A')), {...entry('b', target('A')), selected: true}]);
    expect(plan.map((e) => e.role)).toEqual(['MAIN', 'SUPPLEMENT']);
    expect(plan.every((e) => e.flags.includes('shared-target'))).toBe(true);
  });

  it('flags a target that already has a MAIN, never offers it a second MAIN, and starts it unselected', () => {
    const entries = assignTarget([entry('a')], 'a', target('A', true));
    expect(entries[0].selected).toBe(false);
    const plan = planBatch(setSelected(entries, 'a', true));
    expect(plan[0]).toMatchObject({role: 'SUPPLEMENT', flags: ['existing-main']});
  });

  it('assigning a second file to a taken target leaves it unselected and flagged', () => {
    const first = assignTarget([entry('a'), entry('b')], 'a', target('A'));
    const both = assignTarget(first, 'b', target('A'));
    expect(both.map((e) => e.selected)).toEqual([true, false]);
    expect(planBatch(both)[1].flags).toContain('shared-target');
  });

  it('uploads only selected entries that have a target', () => {
    const plan = planBatch([entry('a', target('A')), entry('b', null), {...entry('c', target('C')), selected: false}]);
    expect(toUploadItems(plan).map((i) => i.id)).toEqual(['a']);
  });
});

describe('runPool', () => {
  it('never runs more than the limit at once and runs everything', async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(n);
      active -= 1;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('applyMatches', () => {
  const rows = [row({article_id: 'A', has_pdf: false}), row({article_id: 'B', has_pdf: true})];
  const found = (matches: Record<string, ReportMatch>) => new Map(Object.entries(matches));
  const isA: ReportMatch = {kind: 'matched', articleId: 'A', why: 'doiName'};

  it('a match takes its report, a second file for it starts unselected, and what waits for a choice comes first', () => {
    const tie: ReportMatch = {kind: 'ambiguous', articleIds: ['A', 'B']};
    const entries = [entry('a'), entry('b'), entry('c'), entry('d')];
    const next = applyMatches(entries, found({a: isA, b: isA, c: tie, d: {kind: 'unmatched'}}), rows);
    expect(next.map((e) => [e.id, e.target?.articleId ?? null, e.selected])).toEqual([
      ['c', null, false],
      ['d', null, false],
      ['a', 'A', true],
      ['b', 'A', false],
    ]);
    expect(next[0].match).toEqual(tie);
    expect(planBatch(next)[3].flags).toContain('shared-target');
  });

  it('a matched report that already has a MAIN starts unselected', () => {
    const [only] = applyMatches([entry('a')], found({a: {kind: 'matched', articleId: 'B', why: 'doiStored'}}), rows);
    expect(only.selected).toBe(false);
    expect(planBatch([only])[0].flags).toContain('existing-main');
  });
});
