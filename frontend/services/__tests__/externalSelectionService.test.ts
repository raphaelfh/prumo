/** The external-selection service: URLs, bodies and the ErrorResult it returns (real client, MSW). */
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {previewExternalSelection, putExternalSelection, removeExternalSelections} from '@/services/externalSelectionService';

const A1 = '00000000-0000-0000-0000-0000000000a1';

describe('externalSelectionService', () => {
  it('posts the ids to the preview and returns the data', async () => {
    let body: unknown;
    server.use(
      http.post('*/api/v1/projects/p1/external-selection/preview', async ({request}) => {
        body = await request.json();
        return HttpResponse.json({
          ok: true,
          data: {items: [], entering: 0, overlapping: 0, already_selected: 0, refused: 0},
        });
      }),
    );
    const result = await previewExternalSelection('p1', [A1]);
    expect(body).toEqual({article_ids: [A1]});
    expect(result.ok).toBe(true);
  });

  it('puts the provenance and returns the counts', async () => {
    let body: unknown;
    server.use(
      http.put('*/api/v1/projects/p1/external-selection', async ({request}) => {
        body = await request.json();
        return HttpResponse.json({
          ok: true,
          data: {selected: 1, already_selected: 0, overlapping: 0, skipped: []},
        });
      }),
    );
    const result = await putExternalSelection('p1', {article_ids: [A1], source: 'Registry', selected_on: null});
    expect(body).toEqual({article_ids: [A1], source: 'Registry', selected_on: null});
    expect(result).toEqual({ok: true, data: {selected: 1, already_selected: 0, overlapping: 0, skipped: []}});
  });

  it('keeps the status of a refusal on the error', async () => {
    server.use(
      http.put('*/api/v1/projects/p1/external-selection', () =>
        HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'Managers only'}}, {status: 403}),
      ),
    );
    const result = await putExternalSelection('p1', {article_ids: [A1], source: 'Registry'});
    expect(result.ok).toBe(false);
    if (!result.ok) expect((result.error as ApiError).status).toBe(403);
  });

  it('deletes with the ids in the body and returns the removed count', async () => {
    let body: unknown;
    server.use(
      http.delete('*/api/v1/projects/p1/external-selection', async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: {removed: 1}});
      }),
    );
    const result = await removeExternalSelections('p1', [A1]);
    expect(body).toEqual({article_ids: [A1]});
    expect(result).toEqual({ok: true, data: {removed: 1}});
  });
});
