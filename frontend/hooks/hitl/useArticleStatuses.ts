/**
 * The articles of a scope with the status of each, for the worklist and the
 * dashboard of both kinds: one read path and one rule (`articleStatus`), so a
 * tile never disagrees with the rows it counts.
 *
 * A read that failed with nothing to show is `error`, a pending or paused one
 * `loading`; neither is ever an empty list or a zero.
 */
import {useActiveTemplateStructure} from '@/hooks/extraction/useActiveTemplateStructure';
import {resolveProgressGate, useCallerArticleProgress} from '@/hooks/extraction/useCallerArticleProgress';
import {useProjectArticlesQuery} from '@/hooks/shared/useProjectArticlesQuery';
import type {ReviewKind} from '@/lib/comparison/permissions';
import {articleStatus, offeredStatuses, type ArticleStatus} from '@/lib/hitl/articleStatus';
import {scopedRowProgress} from '@/lib/qa/scopedProgress';
import {nextStepFor, type NextStep} from '@/lib/runs/nextStep';
import type {ListScope} from '@/lib/scope';
import type {ArticleListItem} from '@/services/articlesService';

export interface ArticleStanding {
  status: ArticleStatus;
  /** Share of the required questions the caller answered, 0 to 100. */
  percent: number;
  /** What comes after the caller's part, and who does it: told once they finished. */
  next: NextStep | null;
}

/** The caller has not begun, or it is not read yet. */
export const NOTHING_DONE: ArticleStanding = {status: 'todo', percent: 0, next: null};

type ArticleStatuses =
  | {state: 'loading'}
  | {state: 'signedOut'}
  | {state: 'error'; failed: 'articles' | 'progress'; retry: () => void}
  | {state: 'ready'; articles: ArticleListItem[]; statuses: readonly ArticleStatus[]; standingOf: (articleId: string) => ArticleStanding};

interface UseArticleStatusesParams {
  kind: ReviewKind;
  projectId: string;
  templateId: string;
  /** Only its `scope_rules` are read: the parts a study type takes out of play are not owed. */
  templateSchema?: Record<string, unknown> | null;
  scope: ListScope;
}

export function useArticleStatuses({
  kind, projectId, templateId, templateSchema, scope,
}: UseArticleStatusesParams): ArticleStatuses {
  const articles = useProjectArticlesQuery(projectId, scope);
  // The published form: an unpublished draft edit must not move anybody's progress.
  const structure = useActiveTemplateStructure(projectId, templateId);
  const progress = useCallerArticleProgress(projectId, templateId, kind);
  const {entityTypes} = structure;

  const standings = new Map<string, ArticleStanding>();
  for (const [articleId, own] of progress.valuesByArticle) {
    const status = articleStatus(own);
    const percent = status === 'in_progress'
      ? scopedRowProgress(templateSchema, entityTypes, own.instances, own.values)
      : 0;
    standings.set(articleId, {
      status,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      next: status === 'finished' ? nextStepFor(own.others) : null,
    });
  }

  const gate = resolveProgressGate(progress, structure);
  if (gate.state === 'authResolving') return {state: 'loading'};
  if (gate.state === 'signedOut') return {state: 'signedOut'};
  if (gate.state === 'error') return {state: 'error', failed: 'progress', retry: gate.retry};
  if (articles.data === undefined && articles.isError) {
    return {state: 'error', failed: 'articles', retry: () => void articles.refetch()};
  }
  if (gate.state === 'loading' || articles.data === undefined) return {state: 'loading'};
  return {
    state: 'ready',
    articles: articles.data,
    statuses: offeredStatuses(progress.valuesByArticle.values()),
    standingOf: (articleId) => standings.get(articleId) ?? NOTHING_DONE,
  };
}
