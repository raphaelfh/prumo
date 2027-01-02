/**
 * What a worklist and a dashboard may say about one article, for both kinds.
 *
 * Blind review: the stage is everybody's (it is on the article's page too);
 * everything before consensus is the CALLER's own work, with one exception:
 * whoever may start consensus is told when everybody has finished
 * (`ready_to_compare`, null for everybody else). Apart from that
 * nobody is told that a colleague has begun, answered or finished: an article
 * that only somebody else worked on is "to do" for the caller, as is one that
 * was merely opened. Somebody who may only look has no work of their own: until
 * consensus the article is "open" to them, whoever worked on it.
 */
import type {ArticleProgressData} from '@/services/articleProgressService';

/** In the order an article goes through them; `open` is the first three to somebody who may only look. */
export const ARTICLE_STATUSES = ['open', 'todo', 'in_progress', 'finished', 'ready', 'consensus', 'published'] as const;
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

type StatusFacts = Pick<ArticleProgressData, 'stage' | 'finished_by_caller' | 'ready_to_compare'> & {values: readonly unknown[]};

export function articleStatus(facts: StatusFacts | undefined, canAnswer: boolean): ArticleStatus {
  if (facts?.stage === 'finalized') return 'published';
  if (facts?.stage === 'consensus') return 'consensus';
  if (!canAnswer) return 'open';
  if (facts === undefined) return 'todo';
  if (facts.ready_to_compare) return 'ready';
  if (facts.finished_by_caller) return 'finished';
  return facts.values.length > 0 ? 'in_progress' : 'todo';
}

/** Whether the answers of this article wait for the caller to compare and publish them: never for somebody who may not start consensus. */
export function waitsToBeCompared(facts: StatusFacts | undefined): boolean {
  const status = articleStatus(facts, true);
  return status === 'ready' || (status === 'consensus' && facts?.ready_to_compare !== null);
}

/** Whether the caller's own next step is on this article: their part, or what comes after everybody's. */
export function waitsForCaller(facts: StatusFacts | undefined): boolean {
  const status = articleStatus(facts, true);
  return status === 'todo' || status === 'in_progress' || waitsToBeCompared(facts);
}

/** The statuses the caller can meet: "ready" only where the server tells it. */
export function offeredStatuses(
  all: Iterable<Pick<StatusFacts, 'ready_to_compare'>>, canAnswer: boolean,
): readonly ArticleStatus[] {
  if (!canAnswer) return ['open', 'consensus', 'published'];
  const told = [...all].some((facts) => facts.ready_to_compare !== null);
  return ARTICLE_STATUSES.filter((status) => status !== 'open' && (told || status !== 'ready'));
}

/** Sort key: the order of the statuses, then the share the caller answered. */
export function statusRank(status: ArticleStatus, percent: number): number {
  return ARTICLE_STATUSES.indexOf(status) * 1000 + (status === 'in_progress' ? percent : 0);
}

export function countStatuses(statuses: Iterable<ArticleStatus>): Record<ArticleStatus, number> {
  const counts: Record<ArticleStatus, number> = {open: 0, todo: 0, in_progress: 0, finished: 0, ready: 0, consensus: 0, published: 0};
  for (const status of statuses) counts[status] += 1;
  return counts;
}
