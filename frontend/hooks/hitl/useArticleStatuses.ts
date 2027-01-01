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
import {scopedRequiredLeft, scopedRowProgress} from '@/lib/qa/scopedProgress';
import {nextStepFor, type NextStep} from '@/lib/runs/nextStep';
import type {ListScope} from '@/lib/scope';
import type {ArticleListItem} from '@/services/articlesService';

export interface ArticleStanding {
  status: ArticleStatus;
  /** Share of the required questions the caller answered, 0 to 100. */
  percent: number;
  /** What comes after the caller's part, and who does it: told once they finished. */
  next: NextStep | null;
  /** Required questions without an answer: the caller's, once they finished, or the published ones. */
  unanswered: number;
}

/** Nobody's answers are known: the caller has not begun, or it is not read yet. */
export const nothingDone = (canAnswer: boolean): ArticleStanding =>
  ({status: articleStatus(undefined, canAnswer), percent: 0, next: null, unanswered: 0});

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
  /** False for somebody who may only look: nothing is theirs to do. */
  canAnswer: boolean;
}

export function useArticleStatuses({
  kind, projectId, templateId, templateSchema, scope, canAnswer,
}: UseArticleStatusesParams): ArticleStatuses {
  const articles = useProjectArticlesQuery(projectId, scope);
  // The published form: an unpublished draft edit must not move anybody's progress.
  const structure = useActiveTemplateStructure(projectId, templateId);
  const progress = useCallerArticleProgress(projectId, templateId, kind);
  const {entityTypes} = structure;

  const standings = new Map<string, ArticleStanding>();
  for (const [articleId, own] of progress.valuesByArticle) {
    const status = articleStatus(own, canAnswer);
    const percent = status === 'in_progress'
      ? scopedRowProgress(templateSchema, entityTypes, own.instances, own.values)
      : 0;
    // A question can become required after somebody finished, or an assessment was published without it.
    const finished = own.finished_by_caller && (status === 'finished' || status === 'ready');
    const ownLeft = finished ? scopedRequiredLeft(templateSchema, entityTypes, own.instances, own.values) : 0;
    standings.set(articleId, {
      status,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      next: status === 'finished' ? nextStepFor(own.others) : null,
      unanswered: status === 'published' ? own.published_unanswered ?? 0 : ownLeft,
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
    statuses: offeredStatuses(progress.valuesByArticle.values(), canAnswer),
    standingOf: (articleId) => standings.get(articleId) ?? nothingDone(canAnswer),
  };
}
