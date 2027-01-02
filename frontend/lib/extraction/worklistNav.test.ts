import { describe, expect, it } from 'vitest';

import { nextArticleToDo } from '@/lib/extraction/worklistNav';
import { waitsForCaller } from '@/lib/hitl/articleStatus';

const arts = ['a', 'b', 'c'].map((id) => ({ id }));

describe('nextArticleToDo', () => {
  it.each([
    ['skips what is done', 'a', ['c'], 'c'],
    ['goes on from the top after the last one', 'c', ['b'], 'b'],
    ['never names the open article', 'b', ['b'], undefined],
    ['starts at the top from an article outside the list', 'z', ['a', 'b'], 'a'],
    ['names none when nothing is left', 'a', [], undefined],
  ])('%s', (_name, current, waiting, next) => {
    expect(nextArticleToDo(arts, current, (id) => waiting.includes(id))?.id).toBe(next);
  });
});

describe('waitsForCaller', () => {
  const facts = { stage: 'extract' as const, finished_by_caller: false, ready_to_compare: null, values: [] };
  it.each([
    ['nothing begun', undefined, true],
    ['some answers', { ...facts, values: [1] }, true],
    ['the own part finished', { ...facts, finished_by_caller: true }, false],
    ['everybody finished, for whoever may compare', { ...facts, finished_by_caller: true, ready_to_compare: true }, true],
    ['consensus, for whoever may compare', { ...facts, stage: 'consensus' as const, ready_to_compare: false }, true],
    ['consensus, for a reviewer', { ...facts, stage: 'consensus' as const }, false],
    ['published', { ...facts, stage: 'finalized' as const }, false],
  ])('%s', (_name, own, waits) => {
    expect(waitsForCaller(own)).toBe(waits);
  });
});
