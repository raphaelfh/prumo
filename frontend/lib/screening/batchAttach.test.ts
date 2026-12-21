import {describe, expect, it} from 'vitest';

import type {FileMatchResult} from '@/services/articleFileMatchService';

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
  const entries = [entry('a'), entry('b'), entry('c'), entry('d')];
  const results: FileMatchResult[] = [
    {index: 0, filename: 'a.pdf', status: 'matched', candidates: [{article_id: 'A', title: 'Report A', has_main: false}]},
    {index: 1, filename: 'b.pdf', status: 'matched', candidates: [{article_id: 'A', title: 'Report A', has_main: false}]},
    {
      index: 2,
      filename: 'c.pdf',
      status: 'ambiguous',
      candidates: [
        {article_id: 'E', title: 'Report E', has_main: false},
        {article_id: 'F', title: 'Report F', has_main: true},
      ],
    },
    {index: 3, filename: 'd.pdf', status: 'unmatched', candidates: []},
  ];

  it('proposes matched reports, leaves ties and misses for the user, and flags a shared target', () => {
    const next = applyMatches(entries, results);
    expect(next.map((e) => e.target?.articleId ?? null)).toEqual(['A', 'A', null, null]);
    expect(next.map((e) => e.selected)).toEqual([true, false, false, false]); // second file for A starts unselected
    expect(next[2].match).toMatchObject({kind: 'ambiguous'});
    expect(next[2].match).toEqual({
      kind: 'ambiguous',
      candidates: [
        {articleId: 'E', title: 'Report E', hasMain: false},
        {articleId: 'F', title: 'Report F', hasMain: true},
      ],
    });
    expect(next[3].match).toEqual({kind: 'unmatched'});
    expect(planBatch(next)[1].flags).toContain('shared-target');
  });

  it('starts a matched report that already has a MAIN unselected', () => {
    const [only] = applyMatches(
      [entry('a')],
      [{index: 0, filename: 'a.pdf', status: 'matched', candidates: [{article_id: 'A', title: 'T', has_main: true}]}],
    );
    expect(only.selected).toBe(false);
    expect(planBatch([only])[0].flags).toContain('existing-main');
  });

  it('ignores a result whose index is out of range and leaves entries without a result untouched', () => {
    const next = applyMatches([entry('a'), entry('b')], [
      {index: 7, filename: 'x.pdf', status: 'unmatched', candidates: []},
      {index: 1, filename: 'b.pdf', status: 'unmatched', candidates: []},
    ]);
    expect(next[0].match).toBeUndefined();
    expect(next[1].match).toEqual({kind: 'unmatched'});
  });
});
