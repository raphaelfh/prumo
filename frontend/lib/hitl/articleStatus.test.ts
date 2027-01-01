import {describe, expect, it} from 'vitest';

import {articleStatus, countStatuses, offeredStatuses, statusRank} from '@/lib/hitl/articleStatus';

const own = (over: Partial<Parameters<typeof articleStatus>[0] & object> = {}) => ({
  stage: 'extract' as const,
  finished_by_caller: false,
  ready_to_compare: null,
  values: [] as unknown[],
  ...over,
});

describe('articleStatus', () => {
  it('a published or in-consensus article says its stage, whatever the caller did', () => {
    expect(articleStatus(own({stage: 'finalized', finished_by_caller: true, values: [{}]}))).toBe('published');
    expect(articleStatus(own({stage: 'consensus'}))).toBe('consensus');
  });

  it('before consensus it says only what the caller did', () => {
    expect(articleStatus(own({finished_by_caller: true, values: [{}]}))).toBe('finished');
    expect(articleStatus(own({values: [{}]}))).toBe('in_progress');
  });

  it('an article somebody else began, or that was only opened, is still to do for the caller', () => {
    expect(articleStatus(own())).toBe('todo');
    expect(articleStatus(own({stage: 'pending'}))).toBe('todo');
    expect(articleStatus(own({stage: null}))).toBe('todo');
    expect(articleStatus(undefined)).toBe('todo');
  });

  it('tells whoever may start consensus that everybody has finished, until it starts', () => {
    const ready = {ready_to_compare: true};
    expect(articleStatus(own(ready))).toBe('ready');
    expect(articleStatus(own({...ready, finished_by_caller: true, values: [{}]}))).toBe('ready');
    expect(articleStatus(own({...ready, stage: 'consensus'}))).toBe('consensus');
    expect(articleStatus(own({ready_to_compare: false}))).toBe('todo');
  });
});

it('offers "ready" only to somebody the server tells it', () => {
  expect(offeredStatuses([own(), own({ready_to_compare: false})])).toContain('ready');
  expect(offeredStatuses([own()])).not.toContain('ready');
  expect(offeredStatuses([])).not.toContain('ready');
});

it('sorts from nothing done to published, and by the share answered in between', () => {
  const ranks = [
    statusRank('todo', 0), statusRank('in_progress', 0), statusRank('in_progress', 90),
    statusRank('finished', 100), statusRank('ready', 0), statusRank('consensus', 0), statusRank('published', 0),
  ];
  expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
  expect(new Set(ranks).size).toBe(ranks.length);
});

it('counts every status, the absent ones as zero', () => {
  expect(countStatuses(['todo', 'todo', 'published'])).toEqual({
    todo: 2, in_progress: 0, finished: 0, ready: 0, consensus: 0, published: 1,
  });
});
