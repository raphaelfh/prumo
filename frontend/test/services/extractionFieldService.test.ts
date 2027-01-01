/**
 * extractionFieldService — typed-endpoint write layer (B-7 Task 5).
 *
 * Every write goes through apiClient onto the B-7 endpoints — these
 * tests mock apiClient (never supabase) and assert URL + body shapes.
 * What a refusal says is in `templateRefusals.test.ts`.
 */
import {beforeEach, describe, expect, it, vi} from 'vitest';

const {apiClientMock, ApiError} = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      public code: string,
      message: string,
      public status: number,
    ) {
      super(message);
      this.name = 'ApiError';
    }
  }
  return {apiClientMock: vi.fn(), ApiError};
});

vi.mock('@/integrations/api/client', () => ({
  apiClient: apiClientMock,
  ApiError,
}));
vi.mock('@/integrations/supabase/client', () => ({supabase: {from: vi.fn()}}));
vi.mock('@/lib/copy', () => ({t: (ns: string, key: string) => `${ns}.${key}`}));

import {
  deleteField,
  insertField,
  moveField,
  reorderFields,
  updateField,
} from '@/services/extractionFieldService';
import type {ExtractionFieldInsert} from '@/types/extraction';

const FIELD_ROW = {
  id: 'f1',
  entity_type_id: 'sec',
  name: 'peso',
  label: 'Peso',
  description: null,
  field_type: 'text',
  is_required: false,
  validation_schema: {},
  allowed_values: null,
  unit: null,
  allowed_units: null,
  llm_description: null,
  sort_order: 1,
  created_at: '2026-08-08T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('insertField — POST onto the typed create endpoint', () => {
  const NEW_FIELD: ExtractionFieldInsert = {
    entity_type_id: 'sec',
    name: 'peso',
    label: 'Peso',
    description: null,
    field_type: 'text',
    is_required: false,
    validation_schema: {},
    allowed_values: null,
    unit: null,
    allowed_units: null,
    sort_order: 1,
  };

  it('POSTs the field body to the template-scoped endpoint and returns the created row', async () => {
    apiClientMock.mockResolvedValue(FIELD_ROW);

    const result = await insertField('p1', 't1', NEW_FIELD);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/projects/p1/templates/t1/fields',
      {method: 'POST', body: {...NEW_FIELD, request_id: expect.any(String)}},
    );
    expect(result.data).toEqual(FIELD_ROW);
  });
});

describe('updateField — PATCH onto the typed update endpoint', () => {
  it('PATCHes only the given updates and returns the updated row', async () => {
    apiClientMock.mockResolvedValue({...FIELD_ROW, label: 'Peso corporal'});

    const result = await updateField('p1', 't1', 'f1', {label: 'Peso corporal'});

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/projects/p1/templates/t1/fields/f1',
      {method: 'PATCH', body: {label: 'Peso corporal'}},
    );
    expect(result.data.label).toBe('Peso corporal');
  });
});

describe('deleteField — DELETE onto the typed endpoint', () => {
  it('DELETEs via the typed endpoint and resolves ok', async () => {
    apiClientMock.mockResolvedValue({id: 'f1', deleted: true});

    const result = await deleteField('p1', 't1', 'f1');

    expect(result.ok).toBe(true);
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/projects/p1/templates/t1/fields/f1',
      {method: 'DELETE'},
    );
  });
});

describe('reorderFields — ONE atomic batch call (replaces the N-UPDATEs loop)', () => {
  const BATCH = [
    {id: 'f1', sort_order: 1},
    {id: 'f2', sort_order: 2},
  ];

  it('POSTs the whole batch to the reorder endpoint in a single call', async () => {
    apiClientMock.mockResolvedValue({updated_count: 2});

    const result = await reorderFields('p1', 't1', BATCH);

    expect(result.ok).toBe(true);
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/projects/p1/templates/t1/fields/reorder',
      {method: 'POST', body: {updates: BATCH}},
    );
  });

  it('surfaces a refused batch as ok:false with the backend message (all-or-nothing, no partial success)', async () => {
    apiClientMock.mockRejectedValue(
      new ApiError('HTTP_ERROR', 'One or more fields not found in template', 404),
    );

    const result = await reorderFields('p1', 't1', BATCH);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('not found');
  });
});

describe('moveField — typed move endpoint (destination + landing position)', () => {
  it('POSTs {entity_type_id, sort_order} to the move endpoint and returns the updated row', async () => {
    const row = {...FIELD_ROW, entity_type_id: 'sec-2', sort_order: 5};
    apiClientMock.mockResolvedValue(row);

    const result = await moveField('p1', 't1', 'f1', 'sec-2', 5);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/projects/p1/templates/t1/fields/f1/move',
      {method: 'POST', body: {entity_type_id: 'sec-2', sort_order: 5}},
    );
    expect(result.data).toEqual(row);
  });

  it('passes the 422 cross-template refusal through untranslated (generic fallback, panel 17)', async () => {
    apiClientMock.mockRejectedValue(
      new ApiError('HTTP_ERROR', 'Destination section does not belong to template', 422),
    );

    const result = await moveField('p1', 't1', 'f1', 'other-template-sec', 0);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('does not belong');
  });
});
