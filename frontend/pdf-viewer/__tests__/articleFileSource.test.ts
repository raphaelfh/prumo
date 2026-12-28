import {expect, it, vi} from 'vitest';

const createSignedUrl = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({supabase: {storage: {from: () => ({createSignedUrl})}}}));

import {articleFileSourceFromStorageKey} from '../adapters/articleFileSource';

it('a refused address keeps its kind and status, which the loader logs', async () => {
  const refused = Object.assign(new Error('Object not found'), {name: 'StorageApiError', status: 404});
  createSignedUrl.mockResolvedValue({data: null, error: refused});
  await expect(articleFileSourceFromStorageKey('p/a.pdf').load()).rejects.toMatchObject({name: 'StorageApiError', status: 404});
});
