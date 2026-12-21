import {vi} from 'vitest';

import type {ListScope} from '@/lib/scope';

/**
 * A `vi.mock('@/services/articleScopeService', ...)` factory answering every
 * scope with `ids`. Default `unconfigured` screening resolves to `all`, the
 * list the old loaders showed. Use it inline:
 * `vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([...]))`
 */
export function scopeServiceMock(
  ids: string[],
  screening: 'configured' | 'unconfigured' = 'unconfigured',
  externalSelected = 0,
) {
  return {
    fetchArticleScope: vi.fn(async (_projectId: string, scope: ListScope) => ({
      ok: true as const,
      data: {scope, ids, count: ids.length, screening, awaiting_full_text: 0, external_selected: externalSelected},
    })),
  };
}
