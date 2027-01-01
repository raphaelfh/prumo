/** What a refused save means for the person, when no later try can work. */
import { ApiError } from '@/integrations/api/client';
import { t } from '@/lib/copy';

/** Somebody removed the entry the answer is in: that answer is lost, and it alone. */
export const isEntryRemoved = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'ENTRY_REMOVED';

/** What `ensure_project_reviewer` answers a member who may only read. The refusal has no code of its own. */
const VIEWER_REFUSAL = 'Reviewer role required';

/** Says what is known: the role changed, or, for any other refusal, each thing it can be. */
export const finalSaveText = (error: unknown): string =>
  t('extraction', error instanceof ApiError && error.status === 403 && error.message === VIEWER_REFUSAL
    ? 'errors_saveViewerNow'
    : 'errors_saveNoLongerPossible');
