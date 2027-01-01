/**
 * What a worklist and a dashboard may say about one article, for both kinds.
 *
 * Blind review: the stage is everybody's (it is on the article's page too);
 * everything before consensus is the CALLER's own work. Nobody is told that a
 * colleague has begun, answered or finished, and no status hints at it: an
 * article that only somebody else worked on is "to do" for the caller, as is
 * one that was merely opened.
 */
import type {ArticleProgressData} from '@/services/articleProgressService';

/** In the order an article goes through them. */
export const ARTICLE_STATUSES = ['todo', 'in_progress', 'finished', 'consensus', 'published'] as const;
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

type StatusFacts = Pick<ArticleProgressData, 'stage' | 'finished_by_caller'> & {values: readonly unknown[]};

export function articleStatus(facts: StatusFacts | undefined): ArticleStatus {
  if (facts === undefined) return 'todo';
  if (facts.stage === 'finalized') return 'published';
  if (facts.stage === 'consensus') return 'consensus';
  if (facts.finished_by_caller) return 'finished';
  return facts.values.length > 0 ? 'in_progress' : 'todo';
}

/** Sort key: the order of the statuses, then the share the caller answered. */
export function statusRank(status: ArticleStatus, percent: number): number {
  return ARTICLE_STATUSES.indexOf(status) * 1000 + (status === 'in_progress' ? percent : 0);
}

export function countStatuses(statuses: Iterable<ArticleStatus>): Record<ArticleStatus, number> {
  const counts: Record<ArticleStatus, number> = {todo: 0, in_progress: 0, finished: 0, consensus: 0, published: 0};
  for (const status of statuses) counts[status] += 1;
  return counts;
}
