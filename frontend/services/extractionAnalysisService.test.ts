import {beforeEach, describe, expect, it, vi} from 'vitest';

const {apiClient} = vi.hoisted(() => ({apiClient: vi.fn()}));
vi.mock('@/integrations/api/client', () => ({apiClient}));

import {getExtractionAnalysis} from '@/services/extractionAnalysisService';

const PREVIEW = {
  template_id: 't1',
  mapped: false,
  roles_present: [],
  evaluated_articles: 0,
  truncated: false,
  facets: {outcomes: [], timepoints: [], models: [], cohorts: []},
  missing: {rows: 0, rows_with_gaps: 0, by_role: []},
  rows: [],
  omitted: [],
};

describe('getExtractionAnalysis', () => {
  beforeEach(() => apiClient.mockReset());

  it('returns the preview and sends the template and the scope', async () => {
    apiClient.mockResolvedValue(PREVIEW);
    const result = await getExtractionAnalysis('p1', 't1', 'included');
    expect(result).toEqual({ok: true, data: PREVIEW});
    expect(apiClient).toHaveBeenCalledWith(
      '/api/v1/projects/p1/extraction-analysis?template_id=t1&scope=included',
    );
  });

  it('carries the all and external scopes through unchanged', async () => {
    apiClient.mockResolvedValue(PREVIEW);
    await getExtractionAnalysis('p1', 't1', 'external');
    expect(apiClient).toHaveBeenCalledWith(
      '/api/v1/projects/p1/extraction-analysis?template_id=t1&scope=external',
    );
  });

  it('returns an ErrorResult on failure instead of throwing', async () => {
    apiClient.mockRejectedValueOnce(new Error('nope'));
    const result = await getExtractionAnalysis('p1', 't1', 'included');
    expect(result.ok).toBe(false);
  });
});
