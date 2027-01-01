/** What a chunk that fails does to the ones after it. */
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/sectionExtractionService', () => ({SectionExtractionService: {extractAllSections: vi.fn()}}));

import {processSectionsInChunks} from '@/hooks/extraction/helpers/processSectionsInChunks';
import {APIError} from '@/lib/ai-extraction/errors';
import {SectionExtractionService} from '@/services/sectionExtractionService';

const extract = vi.mocked(SectionExtractionService.extractAllSections);
const sections = ['s1', 's2', 's3'].map((id) => ({id, name: id, label: id, sort_order: 0}));
const run = () =>
  processSectionsInChunks({
    sections,
    baseRequest: {projectId: 'p1', articleId: 'a1', templateId: 't1', parentInstanceId: 'i1', extractAllSections: true},
    chunkSize: 1,
  });
const done = {ok: true, data: {sections: [{success: true}], totalSuggestionsCreated: 1}} as never;
const noKey = new APIError('no key', 409, undefined, 'MISSING_API_KEY');

beforeEach(() => {
  extract.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('processSectionsInChunks', () => {
  it('without a usable engine it stops at once and lets the caller say why', async () => {
    extract.mockRejectedValue(noKey);
    await expect(run()).rejects.toBe(noKey);
    expect(extract).toHaveBeenCalledOnce();
  });

  it('keeps what it has when the key goes half way', async () => {
    extract.mockResolvedValueOnce(done).mockRejectedValue(noKey);
    expect(await run()).toMatchObject({successfulSections: 1, failedSections: 2});
  });

  it('goes on past a failure of another kind', async () => {
    extract.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(done);
    expect(await run()).toMatchObject({successfulSections: 2, failedSections: 1});
  });
});
