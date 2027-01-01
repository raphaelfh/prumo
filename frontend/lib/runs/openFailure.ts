import { ApiError } from '@/integrations/api/client';
import { t } from '@/lib/copy';
import { isArticleRemoved } from '@/lib/runs/refusedSave';

/** There is no form to show, and no error: somebody who can only read opened an article nobody has started,
 * or the article was removed as a duplicate before work on it began. */
export type NoForm = 'not-started' | 'removed';

/** Why an article did not open; `noForm` is null for a real failure. */
export interface OpenFailure {
  message: string;
  noForm: NoForm | null;
}

export const noFormReason = (error: unknown): NoForm | null => {
  if (isArticleRemoved(error)) return 'removed';
  return error instanceof ApiError && error.code === 'RUN_NOT_STARTED' ? 'not-started' : null;
};

export const noFormText = (reason: NoForm): { title: string; desc: string } =>
  reason === 'removed'
    ? { title: t('extraction', 'removedTitle'), desc: t('extraction', 'removedDesc') }
    : { title: t('extraction', 'notStartedTitle'), desc: t('extraction', 'notStartedDesc') };
