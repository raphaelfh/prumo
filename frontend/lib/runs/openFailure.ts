import { ApiError } from '@/integrations/api/client';
import { t } from '@/lib/copy';
import { isArticleRemoved } from '@/lib/runs/refusedSave';

/** There is no form to show, and no error: somebody who can only read opened an article nobody has started,
 * the article was removed as a duplicate before work on it began, it is not in the project any more, or its
 * answers are not published yet and this person gave none (`answersWithheld`). */
export type NoForm = 'not-started' | 'removed' | 'gone' | 'not-published';

/** Why an article did not open; `noForm` is null for a real failure. */
export interface OpenFailure {
  message: string;
  noForm: NoForm | null;
}

export const noFormReason = (error: unknown): NoForm | null => {
  if (isArticleRemoved(error)) return 'removed';
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'ARTICLE_NOT_IN_PROJECT') return 'gone';
  return error.code === 'RUN_NOT_STARTED' ? 'not-started' : null;
};

export const noFormText = (reason: NoForm): { title: string; desc: string } => {
  if (reason === 'removed') return { title: t('extraction', 'removedTitle'), desc: t('extraction', 'removedDesc') };
  if (reason === 'gone') return { title: t('extraction', 'goneTitle'), desc: t('extraction', 'goneDesc') };
  return {
    title: t('extraction', reason === 'not-started' ? 'notStartedTitle' : 'notPublishedTitle'),
    desc: t('extraction', 'shownOncePublished'),
  };
};
