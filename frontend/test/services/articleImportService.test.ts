import {beforeEach, describe, expect, it, vi} from 'vitest';

const apiClientMock = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/integrations/api/client')>()),
  apiClient: apiClientMock,
}));

import {ApiError} from '@/integrations/api/client';
import {importRisRecords} from '@/services/articleImportService';

beforeEach(() => apiClientMock.mockReset());

describe('importRisRecords', () => {
  it('POSTs the records to the RIS route and returns the result', async () => {
    apiClientMock.mockResolvedValueOnce({created: 1, skipped: 0, failed: []});
    const records = [{title: 'T', ris_fields: {TI: ['T']}}];

    const result = await importRisRecords('p1', records);

    expect(apiClientMock).toHaveBeenCalledWith('/api/v1/projects/p1/articles/import/ris', {
      method: 'POST',
      body: {records},
    });
    expect(result).toEqual({ok: true, data: {created: 1, skipped: 0, failed: []}});
  });

  it('keeps the server message on a 403', async () => {
    apiClientMock.mockRejectedValueOnce(new ApiError('FORBIDDEN', 'Reviewer role required', 403));
    const result = await importRisRecords('p1', [{title: 'T', ris_fields: {}}]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Reviewer role required');
  });
});
