/**
 * Map a failed extraction's machine-readable error code to specific toast
 * copy, for the async job path and the sync kickoff alike.
 *
 * The backend attaches a stable ``ExtractionErrorCode`` to job failures it
 * can classify by type (``run_section_extraction_task`` / the status
 * endpoint); the sync models route serves the same code in its typed error
 * envelope. Only the codes that warrant *distinct* copy are mapped — anything
 * else (the generic ``EXTRACTION_FAILED``, or a missing/unknown code) yields
 * ``null`` so the calling hook falls back to its own generic toast.
 *
 * Pure (no IO, no toast): the mapping is unit-tested on its own, and hooks
 * fire it through `hooks/extraction/helpers/showExtractionErrorToast`.
 */
import {engineProblemSentence} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

type ExtractionErrorCode = components['schemas']['ExtractionErrorCode'];

interface ExtractionErrorToast {
  title: string;
  description?: string;
  duration?: number;
}

// Title copy per code. `satisfies` keeps every key a member of the generated
// union, so a code the backend does not emit fails typecheck; the lookup takes
// a plain string because the sync models path reads its code from the untyped
// error envelope. The backend message is actionable for every mapped code but a
// missing key, which has one wording wherever the AI is used.
const TITLE_KEY = {
  MISSING_API_KEY: 'sectionExtractionErrorNoKey',
  PDF_NOT_FOUND: 'sectionExtractionErrorTitle',
  MISSING_ENTITY_KEY: 'sectionExtractionErrorNoEntryKey',
  RUN_BUSY: 'sectionExtractionErrorRunBusy',
  RUN_FINALIZED: 'sectionExtractionErrorRunFinalized',
  ARTICLE_REMOVED_DUPLICATE: 'sectionExtractionErrorRemovedDuplicate',
  LLM_ENDPOINT_UNAVAILABLE: 'sectionExtractionErrorEndpointUnavailable',
} as const satisfies Partial<Record<ExtractionErrorCode, string>>;

function isMapped(code: string | null | undefined): code is keyof typeof TITLE_KEY {
  return code != null && Object.hasOwn(TITLE_KEY, code);
}

export function extractionErrorToast(
  code: string | null | undefined,
  message: string,
): ExtractionErrorToast | null {
  if (!isMapped(code)) {
    return null;
  }
  // Actionable failures hold the toast as long as the generic failure (8 s)
  // so the user can read the remediation.
  const description = code === 'MISSING_API_KEY' ? engineProblemSentence(code) : message;
  return {title: t('extraction', TITLE_KEY[code]), description, duration: 8000};
}
