/** What a refused save means for the person, when no later try can work. */
import { ApiError } from '@/integrations/api/client';
import { t } from '@/lib/copy';

/** Somebody removed the entry the answer is in: that answer is lost, and it alone. */
export const isEntryRemoved = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'ENTRY_REMOVED';

/** The article was removed as a duplicate before any work on it was stored: it takes none (the run view's
 * `removed_duplicate` says the same, and closes the form). */
export const isArticleRemoved = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'ARTICLE_REMOVED_DUPLICATE';

/** No later try of ANY answer can work: the person may not write here any more (403: they left the project,
 * or are a viewer now), the run is gone (404), or its article was removed. What ends one answer alone
 * (`isEntryRemoved`) is not in here; every other refusal is tried again. */
export const isFinalRefusal = (error: unknown): boolean =>
  isArticleRemoved(error) || (error instanceof ApiError && (error.status === 403 || error.status === 404));

/** What `ensure_project_reviewer` answers a member who may only read. The refusal has no code of its own. */
const VIEWER_REFUSAL = 'Reviewer role required';

/** Why a step was refused, for a page that reads the article again: the role the person has now (403), or the
 * server's own reason. */
export const refusedStepText = (error: unknown, fallback: string): string =>
  error instanceof ApiError && error.status === 403
    ? t('runs', 'stepRoleChanged')
    : (error instanceof Error && error.message) || fallback;

/** Says what is known: the article or the role, or, for any other refusal, each thing it can be. */
export const finalSaveText = (error: unknown): string =>
  isArticleRemoved(error) ? t('extraction', 'errors_articleRemoved') : t('extraction', error instanceof ApiError && error.status === 403 && error.message === VIEWER_REFUSAL
    ? 'errors_saveViewerNow'
    : 'errors_saveNoLongerPossible');
