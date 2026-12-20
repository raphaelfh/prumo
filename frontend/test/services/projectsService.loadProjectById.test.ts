import {beforeEach, describe, expect, it, vi} from 'vitest';

const single = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {from: () => ({select: () => ({eq: () => ({single})})})},
}));

import {loadProjectById, ProjectReadError} from '@/services/projectsService';

beforeEach(() => single.mockReset());

describe('loadProjectById failure kinds', () => {
  it.each([
    ['zero rows (RLS or missing)', {error: {code: 'PGRST116', message: 'no rows'}, status: 406}, 'not_found'],
    ['HTTP 403', {error: {code: 'PGRST301', message: 'denied'}, status: 403}, 'forbidden'],
    ['insufficient privilege', {error: {code: '42501', message: 'denied'}, status: 401}, 'forbidden'],
    ['anything else', {error: {code: '57014', message: 'timeout'}, status: 500}, 'failed'],
  ])('%s -> %s', async (_label, response, kind) => {
    single.mockResolvedValue({data: null, ...response});

    const result = await loadProjectById('p1');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(ProjectReadError);
      expect((result.error as ProjectReadError).kind).toBe(kind);
    }
  });

  it('returns the row on success', async () => {
    single.mockResolvedValue({data: {id: 'p1', name: 'P'}, error: null, status: 200});
    expect(await loadProjectById('p1')).toEqual({ok: true, data: {id: 'p1', name: 'P'}});
  });
});
