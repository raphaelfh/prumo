import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const importRisFile = vi.hoisted(() => vi.fn());
vi.mock('@/services/articleImportService', () => ({importRisFile}));

import {useImportRis} from '@/hooks/articles/useImportRis';
import {articleKeys} from '@/lib/query-keys/articles';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {RisFile} from '@/services/articleImportService';

const FILE: RisFile = {name: 'refs.ris', sha256: 'a'.repeat(64), encoding: 'utf-8', format: 'ris', records: [], unreadLines: []};
const SENT = {source: 'embase', searched_on: '2026-12-20'} as const;
const JOINED = {id: 's1', source: 'embase', source_label: null, searched_on: '2026-12-20'};

async function run(search: typeof SENT | null, progress: object, error: Error | null = null) {
  importRisFile.mockResolvedValue({progress: {sha256: FILE.sha256, created: 0, search: null, ...progress}, error});
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const {result} = renderHook(() => useImportRis('p1'), {wrapper});
  await act(() => result.current.importFile.mutateAsync({file: FILE, from: null, search}));
  return invalidate.mock.calls.map(([filters]) => filters!.queryKey);
}

const ARTICLES = [articleKeys.byProject('p1'), articleKeys.library('p1')];
const SEEN = articleKeys.risSeen('p1', FILE.sha256);
const SCREENING = screeningKeys.project('p1');

beforeEach(() => {
  importRisFile.mockReset();
});

describe('useImportRis', () => {
  it.each([
    ['sent', SENT, {}],
    ['only in the answer', null, {search: JOINED}],
  ])('an import that created nothing but names a search refreshes the counts (%s)', async (_, search, progress) => {
    const keys = await run(search, progress);

    expect(keys).toContainEqual(SCREENING);
    for (const key of ARTICLES) expect(keys).not.toContainEqual(key);
  });

  it('an import that created nothing and names no search refreshes no list and no count', async () => {
    expect(await run(null, {})).toEqual([SEEN]);
  });

  it.each([
    ['created an article', {created: 1}, null],
    ['failed', {}, new Error('offline')],
  ])('an import that %s refreshes the lists, the counts and the check of the file', async (_, progress, error) => {
    const keys = await run(null, progress, error);

    for (const key of [...ARTICLES, SCREENING, SEEN]) expect(keys).toContainEqual(key);
  });

  it('hands the search to the import', async () => {
    await run(SENT, {});

    expect(importRisFile).toHaveBeenCalledWith('p1', FILE, null, SENT, expect.any(Function));
  });
});
