import {describe, expect, it, vi} from 'vitest';

// `t` is mocked to echo the copy key so assertions read the key directly.
vi.mock('@/lib/copy', () => ({
  t: (_ns: string, key: string) => key,
}));

import {extractionErrorToast} from '@/lib/ai-extraction/extractionErrorToast';

describe('extractionErrorToast', () => {
  it('maps MISSING_API_KEY to its title + the sentence said wherever the AI is used', () => {
    expect(extractionErrorToast('MISSING_API_KEY', 'No OpenAI API key available.')).toEqual({
      title: 'sectionExtractionErrorNoKey',
      description: 'missing',
      duration: 8000,
    });
  });

  it('maps PDF_NOT_FOUND to the generic error title + the backend message', () => {
    expect(extractionErrorToast('PDF_NOT_FOUND', 'PDF not found. Upload a PDF first.')).toEqual({
      title: 'sectionExtractionErrorTitle',
      description: 'PDF not found. Upload a PDF first.',
      duration: 8000,
    });
  });

  it('maps MISSING_ENTITY_KEY to the entry-key title + the backend message', () => {
    const message = "The repeating section 'Final predictors' declares no entry key.";
    expect(extractionErrorToast('MISSING_ENTITY_KEY', message)).toEqual({
      title: 'sectionExtractionErrorNoEntryKey',
      description: message,
      duration: 8000,
    });
  });

  it('maps RUN_BUSY to the consensus-pause title + the backend message', () => {
    const message = 'AI extraction is paused while this article is in consensus.';
    expect(extractionErrorToast('RUN_BUSY', message)).toEqual({
      title: 'sectionExtractionErrorRunBusy',
      description: message,
      duration: 8000,
    });
  });

  it('maps RUN_FINALIZED to the finalized-article title + the backend message', () => {
    const message = 'This run is finalized.';
    expect(extractionErrorToast('RUN_FINALIZED', message)).toEqual({
      title: 'sectionExtractionErrorRunFinalized',
      description: message,
      duration: 8000,
    });
  });

  it('maps ARTICLE_REMOVED_DUPLICATE to the removed-article title + the backend message', () => {
    const message = 'This article was removed as a duplicate. A manager can undo that in Duplicates.';
    expect(extractionErrorToast('ARTICLE_REMOVED_DUPLICATE', message)).toEqual({
      title: 'sectionExtractionErrorRemovedDuplicate',
      description: message,
      duration: 8000,
    });
  });

  it('maps LLM_ENDPOINT_UNAVAILABLE to the unavailable-endpoint title + the backend message', () => {
    const message = 'The configured endpoint did not answer.';
    expect(extractionErrorToast('LLM_ENDPOINT_UNAVAILABLE', message)).toEqual({
      title: 'sectionExtractionErrorEndpointUnavailable',
      description: message,
      duration: 8000,
    });
  });

  it('returns null for the generic code so the caller uses its own fallback', () => {
    expect(extractionErrorToast('EXTRACTION_FAILED', 'something broke')).toBeNull();
  });

  it('returns null for a missing or unknown code', () => {
    expect(extractionErrorToast(null, 'x')).toBeNull();
    expect(extractionErrorToast(undefined, 'x')).toBeNull();
  });
});
