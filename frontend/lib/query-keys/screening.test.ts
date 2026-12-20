import {partialMatchKey, QueryClient} from '@tanstack/react-query';
import {describe, expect, it, vi} from 'vitest';

import {invalidateScreening, invalidateStudies, screeningKeys} from '@/lib/query-keys/screening';

describe('screeningKeys.records', () => {
  it('is the phase-less family without a trailing undefined', () => {
    const key = screeningKeys.records('p');
    expect(key).toEqual(['screening', 'project', 'p', 'records']);
    expect(key).toHaveLength(4);
  });

  it('appends the phase', () => {
    expect(screeningKeys.records('p', 'title_abstract')).toEqual([
      'screening',
      'project',
      'p',
      'records',
      'title_abstract',
    ]);
  });

  it('nests a phase key under the phase-less family', () => {
    expect(partialMatchKey(screeningKeys.records('p', 'title_abstract'), screeningKeys.records('p'))).toBe(true);
  });
});

describe('screeningKeys.duplicates', () => {
  it('sits under the project prefix', () => {
    expect(screeningKeys.duplicates('p')).toEqual(['screening', 'project', 'p', 'duplicates']);
    expect(partialMatchKey(screeningKeys.duplicates('p'), screeningKeys.project('p'))).toBe(true);
  });
});

describe('screeningKeys.externalSelection', () => {
  it('sits under the project prefix, with the preview under it', () => {
    expect(screeningKeys.externalSelection('p')).toEqual(['screening', 'project', 'p', 'external-selection']);
    expect(screeningKeys.externalPreview('p', ['a'])).toEqual([
      'screening',
      'project',
      'p',
      'external-selection',
      'preview',
      ['a'],
    ]);
    expect(partialMatchKey(screeningKeys.externalPreview('p', ['a']), screeningKeys.externalSelection('p'))).toBe(true);
    expect(partialMatchKey(screeningKeys.externalSelection('p'), screeningKeys.project('p'))).toBe(true);
  });
});

describe('screeningKeys.studies', () => {
  it('sits under the project prefix', () => {
    expect(screeningKeys.studies('p')).toEqual(['screening', 'project', 'p', 'studies']);
    expect(partialMatchKey(screeningKeys.studies('p'), screeningKeys.project('p'))).toBe(true);
  });
});

describe('invalidateScreening', () => {
  it('invalidates a cached studies read of the project', async () => {
    const client = new QueryClient();
    const key = screeningKeys.studies('p');
    client.setQueryData(key, {studies: [], overlap_flags: []});

    await invalidateScreening(client, 'p');

    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('invalidates a cached records query of the project', async () => {
    const client = new QueryClient();
    const key = screeningKeys.records('p', 'title_abstract');
    client.setQueryData(key, {rows: []});
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);

    await invalidateScreening(client, 'p');

    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('leaves another project untouched', async () => {
    const client = new QueryClient();
    const other = screeningKeys.records('q', 'title_abstract');
    client.setQueryData(other, {rows: []});

    await invalidateScreening(client, 'p');

    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  });
});

describe('screeningKeys.scope', () => {
  it('sits under the project key, so every screening invalidation refreshes it', async () => {
    const client = new QueryClient();
    client.setQueryData(screeningKeys.scope('p1', 'included'), {ids: []});
    client.setQueryData(screeningKeys.scope('p2', 'included'), {ids: []});
    await invalidateScreening(client, 'p1');
    expect(client.getQueryState(screeningKeys.scope('p1', 'included'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(screeningKeys.scope('p2', 'included'))?.isInvalidated).toBe(false);
  });
});

describe('screeningKeys.overview', () => {
  it('sits under the project prefix, so every screening write refreshes it', async () => {
    expect(screeningKeys.overview('p')).toEqual(['screening', 'project', 'p', 'overview']);
    expect(partialMatchKey(screeningKeys.overview('p'), screeningKeys.project('p'))).toBe(true);
    const client = new QueryClient();
    client.setQueryData(screeningKeys.overview('p'), {ok: true});
    await invalidateScreening(client, 'p');
    expect(client.getQueryState(screeningKeys.overview('p'))?.isInvalidated).toBe(true);
  });
});

describe('invalidateStudies', () => {
  it('refetches the studies read and the PRISMA counts, and nothing else', async () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    await invalidateStudies(client, 'p');
    expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      screeningKeys.studies('p'),
      screeningKeys.prisma('p'),
    ]);
  });
});

describe('screeningKeys.qualitySummary', () => {
  it('sits under the project prefix and differs by scope and template', async () => {
    const key = screeningKeys.qualitySummary('p1', 'included', 't1');
    expect(partialMatchKey(key, screeningKeys.project('p1'))).toBe(true);
    expect(key).not.toEqual(screeningKeys.qualitySummary('p1', 'all', 't1'));
    expect(key).not.toEqual(screeningKeys.qualitySummary('p1', 'included', 't2'));
    const client = new QueryClient();
    client.setQueryData(key, {ok: true});
    await invalidateScreening(client, 'p1');
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});

describe('screeningKeys.methods', () => {
  it('sits under the project prefix, so every screening write refreshes it', async () => {
    expect(partialMatchKey(screeningKeys.methods('p1'), screeningKeys.project('p1'))).toBe(true);
    const client = new QueryClient();
    client.setQueryData(screeningKeys.methods('p1'), {ok: true});
    await invalidateScreening(client, 'p1');
    expect(client.getQueryState(screeningKeys.methods('p1'))?.isInvalidated).toBe(true);
  });
});
