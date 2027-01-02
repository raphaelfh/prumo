/**
 * The run lifecycle both run screens share (extraction, quality assessment —
 * ADR-0018: QA mirrors extraction): the run view read, the worklist the
 * screen pages through, and every stage command behind the header —
 * Mark ready, Start consensus, consensus resolution, Publish
 * (ADR-0015), Reopen and Reopen to extract (ADR-0017) — plus the
 * blind-review reveal (ADR-0012) and the compare view.
 *
 * Each command runs the same way, once: ask when other people feel it
 * (`question`, worded in `lib/runs/runQuestions`) → flush pending autosave
 * (where the command reads the reviewer's values) → call `runLifecycleService`
 * → invalidate the run's cache family and re-read the screen's own readers.
 * The kind-specific terms (copy, the transition gate) come from
 * `runScreenSpec` and `buildTransition`; a screen never restates them.
 */

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { useConsensusDrafts } from '@/hooks/runs/useConsensusDrafts';
import { articleProgressQuery } from '@/hooks/extraction/useArticleExtractionValues';
import { useReviewerSummary, type ReviewerSummary } from '@/hooks/runs/useReviewerSummary';
import { useRunReviewers } from '@/hooks/runs/useRunReviewers';
import { useProjectWorklist } from '@/hooks/shared/useProjectArticlesQuery';
import { useScopeSelection } from '@/hooks/shared/useScopeSelection';
import type { ComparisonPermissions } from '@/hooks/shared/useComparisonPermissions';
import { useGuardedNavigate } from '@/hooks/useLeaveGuard';
import { ApiError } from '@/integrations/api/client';
import { t } from '@/lib/copy';
import { isNoConnection, type ErrorResult } from '@/lib/error-utils';
import { deriveCanReopenExtraction } from '@/lib/extraction/reopenExtraction';
import { publishedBeforeMap } from '@/lib/extraction/publishedValues';
import { isValueEmpty, toConsensusValueEnvelope } from '@/lib/extraction/valueSemantics';
import { nextArticleToDo } from '@/lib/extraction/worklistNav';
import { waitsForCaller, waitsToBeCompared } from '@/lib/hitl/articleStatus';
import { parseScopeParam, SCOPE_PARAM, withScopeParam } from '@/lib/scope';
import { buildTransition } from '@/lib/runs/buildTransition';
import type { FormQuestion, RunGap } from '@/lib/runs/nextGap';
import { answerText } from '@/lib/runs/answerText';
import { deriveConsensusResolution, publishedByCoord, settledAnswers } from '@/lib/runs/reconciliation';
import { unkeptPublished } from '@/lib/runs/unkeptPublished';
import { nextStepFor } from '@/lib/runs/nextStep';
import { refusedStepText } from '@/lib/runs/refusedSave';
import {
  finalizeQuestion,
  settledMeanwhileQuestion,
  reopenRevisionQuestion,
  reopenToExtractQuestion,
  finishQuestion,
  startConsensusQuestion,
  type RunQuestion,
} from '@/lib/runs/runQuestions';
import { runScreenSpec, type RunScreenKind } from '@/lib/runs/runScreenKind';
import { fetchRunView, runLifecycleService } from '@/services/runLifecycleService';
import { setManagerReviewVisibility } from '@/services/hitlConfigService';
import type { RunHeaderValue, StageTransition } from '@/components/runs/header';
import type { ExtractionRunStage } from '@/types/ai-extraction';

import { runsKeys, type CreateConsensusRequest, type RunViewResponse } from './types';
import { coordKey, type Coord } from '@/lib/runs/coord';

// =================== RUN VIEW ===================

async function readRunView(runId: string): Promise<RunViewResponse> {
  const result = await fetchRunView(runId);
  if (!result.ok) throw result.error;
  return result.data;
}

/**
 * GET /runs/{id}/view — the aggregate both screens render from. The session
 * open seeds this cache entry, so the view is present on first paint.
 */
export function useRunView(runId: string | null | undefined) {
  return useQuery<RunViewResponse>({
    queryKey: runId ? runsKeys.detail(runId) : runsKeys.disabled,
    queryFn: () => readRunView(runId ?? ''),
    enabled: Boolean(runId),
    staleTime: 30_000,
    retry: 1,
  });
}

// =================== WORKLIST ===================

/**
 * The project's article worklist and the moves through it: the header pager,
 * ⌘K, and where a finished form lands (the next article that waits for this
 * person, or the project tab when none does). `articleRoute` is the ONE place a screen states its route.
 */
export function useRunWorklist(p: {
  kind: RunScreenKind;
  projectId: string | undefined;
  articleId: string | undefined;
  articleRoute: (articleId: string) => string;
}) {
  // An edit whose save failed asks before the article changes (useRunValues).
  const navigate = useGuardedNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  // The scope the list the user came from showed (`?scope=`): the pager pages
  // through it, and every route this hook builds keeps it. Without a param the
  // default rule applies and the URLs stay clean.
  const selection = useScopeSelection(p.projectId ?? '');
  const listScope = selection.status === 'ready' ? selection.scope : null;
  const requested =
    selection.status === 'ready' ? selection.requested : parseScopeParam(searchParams.get(SCOPE_PARAM));
  const scoped = useProjectWorklist(p.projectId, listScope);
  // The open article is named from the whole project: a report outside the
  // scope still opens (it just has no pager). A failed selection read leaves no
  // list scope but must not strand a deep link: the open article still resolves
  // from `all`, which is only held back while the selection is loading.
  const everything = useProjectWorklist(p.projectId, selection.status === 'loading' ? null : 'all');
  const currentId = p.articleId ?? '';
  const keep = (path: string) => (requested ? withScopeParam(path, requested) : path);
  const exitRoute = keep(`/projects/${p.projectId}?tab=${runScreenSpec(p.kind).projectTab}`);
  const currentArticle = everything.worklist.find((a) => a.id === currentId) ?? null;
  return {
    articles: scoped.worklist,
    currentArticle,
    isLoading: selection.status === 'loading' || scoped.isLoading || everything.isLoading,
    error: scoped.error ?? everything.error,
    currentId,
    exitRoute,
    goToArticle: (articleId: string) => navigate(keep(p.articleRoute(articleId))),
    /**
     * The article this person goes on with, as it stands now: null when none waits, undefined when it cannot be
     * told. In the order of the Overview: what is to be compared, this article first, then what is still to answer.
     */
    findNextToDo: async (templateId: string, userId: string) => {
      if (scoped.worklist.length === 0) return undefined;
      const progress = await queryClient
        .fetchQuery(articleProgressQuery(p.projectId ?? '', templateId, userId, runScreenSpec(p.kind).reviewKind))
        .catch(() => null);
      if (!progress) return undefined;
      const toCompare = (id: string) => waitsToBeCompared(progress.get(id));
      if (currentArticle && toCompare(currentId)) return currentArticle;
      return nextArticleToDo(scoped.worklist, currentId, toCompare)
        ?? nextArticleToDo(scoped.worklist, currentId, (id) => waitsForCaller(progress.get(id)));
    },
    exit: () => navigate(exitRoute),
    goToOverview: () => navigate(`/projects/${p.projectId}?tab=overview`),
  };
}

export type RunWorklist = ReturnType<typeof useRunWorklist>;

// =================== LIFECYCLE ===================

type LifecycleOp =
  | 'ready'
  | 'advance'
  | 'consensus'
  | 'publish'
  | 'reopen'
  | 'reopen-extraction';

interface CommandVariables {
  op: LifecycleOp;
  call: () => Promise<ErrorResult<unknown>>;
}

/** The term only one kind has. */
type KindTerms =
  | {
      kind: 'extraction';
      /** Required questions still empty on the caller's form: Finish waits for them, as publishing does. */
      ownLeft: number;
    }
  | {
      kind: 'qa';
      /** Required questions in scope that nobody answered: publishing asks first, and never refuses (ADR-0018). */
      unanswered: number;
    };

export type UseRunLifecycleScreenArgs = KindTerms & {
  /** Every question of the caller's form, in its order. */
  questions: readonly FormQuestion[];
  projectId: string | undefined;
  runId: string | null;
  runDetail: RunViewResponse | undefined;
  permissions: ComparisonPermissions;
  currentUserId: string;
  /** The caller's form, by `coordKey`. */
  values: Record<string, unknown>;
  /** Published before the reopen, and with no answer on the caller's form. */
  unkept: Coord[];
  /** Records published values as the caller's own answers; false when that failed, which it says itself. */
  keepPublished: (coordinates: Coord[]) => Promise<boolean>;
  /** Flush pending autosave; rejects when the flush failed. */
  saveNow: () => Promise<unknown>;
  worklist: Pick<RunWorklist, 'findNextToDo' | 'goToArticle' | 'goToOverview' | 'exit'>;
  /**
   * Coords the consensus panel names as owed — extraction's required fields
   * (also its finalize gate), QA's missing override rationales.
   */
  requiredCoords: string[];
  /** Re-resolve the session: a reopened revision is a NEW run. */
  refetchSession: () => Promise<unknown>;
  /** The screen's own readers to re-read after a command changed the run. */
  refreshReaders?: () => Promise<unknown>;
  /** A finalized run found by a separate lookup — the reopen target when the open run is not it. */
  finalizedRunId?: string | null;
  /** Goes to the next question with no answer, the required ones first, and names it. */
  goToNextGap: () => RunGap | null;
  /** Goes to the first of these questions, in the order of the form. */
  goToFirst: (questions: readonly Coord[]) => void;
};

/**
 * One step of the primary action at a time, from the click to the last
 * re-read: a second click in between, from the button, the menu or ⌘K, would
 * ask the server for the same step again. `work` settles its own failures.
 */
function useOneAtATime() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const exclusive = (work: () => Promise<void>): Promise<void> => {
    if (running.current) return Promise.resolve();
    running.current = true;
    setBusy(true);
    const done = () => {
      running.current = false;
      setBusy(false);
    };
    return work().then(done, (err: unknown) => {
      done();
      return Promise.reject(err);
    });
  };
  return { busy, exclusive };
}

interface OpenScreen {
  runId: string | null;
  worklist: UseRunLifecycleScreenArgs['worklist'];
}

/** The screen as it is when asked, null once it is closed: a command outlives the render it began in. */
function useCurrentScreen({ runId, worklist }: OpenScreen): () => OpenScreen | null {
  const ref = useRef<OpenScreen | null>(null);
  useEffect(() => {
    ref.current = { runId, worklist };
    return () => {
      ref.current = null;
    };
  }, [runId, worklist]);
  return () => ref.current;
}

/** How many published answers the server found missing when it refused to publish, or null for another refusal. */
const droppedCount = (err: unknown): number | null =>
  err instanceof ApiError && err.code === 'PUBLISHED_VALUES_DROPPED' ? Number(err.details?.count) : null;

/** A final answer for one question, as the person chose it. */
interface Choice {
  coord: Coord;
  /** The consensus decision the page showed for the question, null when it showed none. */
  seen: string | null;
  answer: Pick<CreateConsensusRequest, 'mode' | 'selected_decision_id' | 'value' | 'rationale'>;
  /** Hears that it is stored. */
  stored?: () => void;
}

const isSettledMeanwhile = (err: unknown): boolean =>
  err instanceof ApiError && err.code === 'CONSENSUS_SETTLED_MEANWHILE';

export function useRunLifecycleScreen(args: UseRunLifecycleScreenArgs) {
  const { kind, projectId, runId, runDetail, permissions, currentUserId } = args;
  const { saveNow, worklist, requiredCoords, refetchSession, refreshReaders } = args;
  const spec = runScreenSpec(kind);
  const queryClient = useQueryClient();
  const currentScreen = useCurrentScreen({ runId, worklist });

  const stage = (runDetail?.run.stage ?? null) as ExtractionRunStage | null;
  const finalized = stage === 'finalized';
  const inConsensusStage = stage === 'consensus';
  const parameters = runDetail?.run.parameters;
  const parentRunId =
    parameters && typeof parameters === 'object' && 'parent_run_id' in parameters
      ? String(parameters.parent_run_id)
      : null;

  // ---- Reviewers ----
  const reviewerSummary: ReviewerSummary = useReviewerSummary(runDetail);
  const reviewerProfiles = useRunReviewers(runId, { enabled: !!runId });
  // Whom the run waits for, and how many of them finished or answered: the server's
  // counts, as far as the caller may know them. Somebody who answered and then left
  // the project is no longer waited for, and still took part.
  const expectedReviewerCount = runDetail?.reviewer_count ?? 0;
  const others = runDetail?.others;
  const nextStep = nextStepFor(others);
  // Finishing and publishing are one step where nobody else works, or worked.
  const alone = others === 'none';
  const drafts = useConsensusDrafts();
  const finalAnswers = publishedByCoord(runDetail?.published_states ?? []);
  // Where every coordinate stands: the one source of each count below.
  const resolution = deriveConsensusResolution({
    consensusDecisions: runDetail?.consensus_decisions ?? [],
    published: finalAnswers,
    divergentCoords: reviewerSummary.divergentCoords,
    decisionCountByCoord: new Map([...reviewerSummary.decisionsByCoord].map(([key, rows]) => [key, rows.length])),
    requiredCoords,
  });
  // What a reopened article had published and no answer holds now: publishing would drop it.
  // The server counts the same (`published_dropped_gate.py`).
  const publishedBefore = runDetail && inConsensusStage ? publishedBeforeMap(runDetail) : {};
  const dropped = unkeptPublished(publishedBefore, (key) =>
    reviewerSummary.filledCoords.has(key) || !isValueEmpty(finalAnswers.get(key)));
  const unkeptKeys = new Set(args.unkept.map((c) => coordKey(c.instanceId, c.fieldId)));
  const isUnkept = (q: Coord) => unkeptKeys.has(coordKey(q.instanceId, q.fieldId));
  // Required, empty, and published before: keeping the published answers fills them, and only an answer
  // does. Quality assessment has no gate on its questions (ADR-0018).
  const requiredToKeep = kind === 'qa' ? [] : args.questions.filter((q) => q.gap === 'required' && isUnkept(q));
  const ownOwed = args.kind === 'extraction' ? args.ownLeft - requiredToKeep.length : 0;
  const hasAnswers = Object.values(args.values).some((v) => !isValueEmpty(v));
  const readyCount = runDetail?.ready_count ?? 0;
  // Where nobody else can answer any more, whoever reads this is the only one waited for.
  const answeredCount = others === 'left' ? null : runDetail?.answered_count ?? null;
  const reviewersHeader: RunHeaderValue['reviewers'] = {
    count: reviewerSummary.reviewers.length,
    expected: expectedReviewerCount,
    answered: answeredCount,
    unresolved: resolution.conflictCount,
    toResolve: resolution.needsAttentionCount,
    ...(stage === 'extract' && !alone && others !== 'left' ? { ready: readyCount } : {}),
  };
  // The caller already flagged themselves ready.
  const isReady = (runDetail?.reviewers_ready ?? []).includes(currentUserId);

  // ---- Commands: flush → command → invalidate, once ----
  const command = useMutation<unknown, Error, CommandVariables>({
    mutationFn: async ({ call }) => {
      const result = await call();
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  const pendingOp = command.isPending ? command.variables?.op ?? null : null;

  const run = (op: LifecycleOp, call: () => Promise<ErrorResult<unknown>>) =>
    command.mutateAsync({ op, call });
  const flushed = () => saveNow().then(() => true).catch(() => false);
  // The whole family: the run's reviewers sit under this key, and who the
  // caller may see changes with the stage (a manager's "Reviewer" columns get
  // their names when consensus starts).
  const invalidateRun = (id: string | null = runId) =>
    id ? queryClient.invalidateQueries({ queryKey: runsKeys.detail(id) }) : Promise.resolve();
  // A refetch failure after a successful command is not the command's failure.
  const reread = () =>
    Promise.all([invalidateRun(), refreshReaders?.()]).catch(() => undefined);
  // The person went to another article, or closed the page, while a step ran.
  const wentElsewhere = () => currentScreen()?.runId !== runId;
  // A step refused: say the reason, and show the run, and what the person may do in it, as they are now.
  // On another article the reason would read as that article's.
  const toastFailure = (fallback: string, what?: string) => async (err: unknown) => {
    const why = refusedStepText(err, fallback);
    if (wentElsewhere()) toast.error(t('runs', 'stepFailedElsewhere'));
    else if (what) toast.error(what, { description: why });
    else toast.error(why);
    const roleMoved = err instanceof ApiError && err.status === 403;
    await Promise.all([reread(), roleMoved ? permissions.refresh() : undefined]);
    return false;
  };

  const { busy, exclusive } = useOneAtATime();

  const [compareChosen, setCompareChosen] = useState(false);

  // ---- The question before a step other people feel ----
  const [asked, setAsked] = useState<{ runId: string | null; question: RunQuestion } | null>(null);
  const ask = (
    text: Omit<RunQuestion, 'onConfirm'> | null,
    onConfirm: () => void | Promise<void>,
  ): void | Promise<void> => {
    if (!text) return onConfirm();
    const closing = (act: () => void | Promise<void>) => () => {
      setAsked(null);
      return act();
    };
    setAsked({
      runId,
      question: {
        ...text,
        onConfirm: closing(onConfirm),
        others: text.others?.map((other) => (other.shows ? other : { ...other, onSelect: closing(other.onSelect) })),
      },
    });
    return undefined;
  };

  // This person's part is done: open what they go on with, and say so. A
  // person who went elsewhere meanwhile stays there.
  const moveOn = async (done: string, then?: string) => {
    const next = wentElsewhere() || !runDetail
      ? undefined
      : await worklist.findNextToDo(runDetail.run.template_id, currentUserId);
    const now = currentScreen();
    if (now?.runId !== runId) {
      if (then) toast.success(done, { description: then });
      else toast.success(done);
      return;
    }
    // Everybody has finished this one: the step that follows is on the screen already.
    if (next && next.id === runDetail?.run.article_id) {
      toast.success(done, { description: t('runs', 'everybodyFinished') });
      return;
    }
    if (next) now.worklist.goToArticle(next.id);
    else now.worklist.exit();
    const where = next ? t('runs', 'nextArticle').replace('{{title}}', next.title)
      : next === null ? t('runs', 'nothingLeft') : t('runs', 'backToList');
    toast.success(done, {
      description: then ? `${then} ${where}` : where,
      ...(next === null ? { duration: 10_000, action: { label: t('runs', 'goToOverview'), onClick: now.worklist.goToOverview } } : {}),
    });
  };

  // "Finish" (reviewer): the advisory ready flag — the run stays in EXTRACT and
  // re-editing stays possible; then the next article opens.
  const markReady = async (id: string) => {
    const ok = await run('ready', () => runLifecycleService.markReady(id, { ready: true }))
      .then(() => true)
      .catch(toastFailure(t('extraction', 'errors_markReadyFailed')));
    if (!ok) return;
    await reread();
    const after = nextStep === 'consensus' ? t('runs', 'afterFinishYou')
      : nextStep === 'manager' ? t('runs', 'afterFinishManager') : undefined;
    await moveOn(spec.markReadySuccess, after);
  };

  // Both publish doors: they answer a refusal the same way. The server counts
  // what would be dropped again, and asks when it is more than was agreed to.
  const publish = async (call: (drop: number) => Promise<ErrorResult<unknown>>, drop: number): Promise<void> => {
    const failure = await run('publish', () => call(drop)).then(() => null, (err: unknown) => ({ err }));
    if (!failure) {
      // What was written and not used was agreed to be left out.
      drafts.clear();
      await reread();
      await moveOn(spec.finalizeSuccess);
      return;
    }
    const droppedNow = droppedCount(failure.err);
    if (droppedNow !== null) await reread();
    if (droppedNow === null || wentElsewhere()) {
      await toastFailure(t('extraction', 'errors_advanceFailed'))(failure.err);
      return;
    }
    const text = finalizeQuestion({ answered: null, expected: 0, singleFiller: 0, unanswered: 0, dropped: droppedNow, unused: 0 });
    void ask(text, () => exclusive(() => publish(call, droppedNow)));
  };

  /** Finishes, keeping the published answers or leaving `drop` of them out. */
  const finish = (choice: { keep: Coord[] } | { drop: number }) =>
    exclusive(async () => {
      if (!runId || !(await flushed())) return;
      if ('keep' in choice && choice.keep.length > 0 && !(await args.keepPublished(choice.keep))) return;
      if (!alone) {
        await markReady(runId);
        return;
      }
      await publish(
        (drop) => runLifecycleService.finishAndPublish(runId, { drop_published: drop }),
        'drop' in choice ? choice.drop : 0,
      );
    });
  // The compare view covers the form: close it first, so the question is there to go to.
  const showForm = () => flushSync(() => setCompareChosen(false));
  const askFinish = (): void | Promise<void> => {
    // A quality assessment's questions that are not required are notes.
    const empty = args.questions.filter((q) => !isUnkept(q) && (kind === 'qa' ? q.gap === 'required' : q.gap !== null));
    const unkept = args.questions.filter(isUnkept);
    const nothing = alone && !hasAnswers;
    const text = isReady && !alone ? null
      : finishQuestion({ unkept, unkeptCount: args.unkept.length, required: requiredToKeep, empty, nothing }, alone);
    if (!text) return finish({ drop: 0 });
    const choices: RunQuestion['others'] = [];
    // A required question stays owed without them, and a form without answers publishes nothing.
    if (args.unkept.length > 0 && requiredToKeep.length === 0 && !nothing) {
      choices.push({
        label: alone ? t('runs', 'publishWithout') : t('runs', 'finishWithout'),
        onSelect: () => finish({ drop: args.unkept.length }),
      });
    }
    const leftOut = requiredToKeep.length > 0 ? requiredToKeep : args.questions.filter((q) => unkept.includes(q) || empty.includes(q));
    if (leftOut.length > 0) {
      const show = () => {
        showForm();
        args.goToFirst(leftOut);
      };
      choices.push({ label: t('runs', 'showFirstEmpty'), onSelect: show, shows: true });
    }
    return ask({ ...text, others: choices }, () => finish({ keep: args.unkept }));
  };

  // "Start consensus" (arbitrator): EXTRACT → CONSENSUS, at will (ADR-0015);
  // asks when someone has not finished. The backend
  // materializes reviewer decisions and auto-reveals a blind manager
  // (run-scoped), surfaced through peers_revealed on the re-read.
  const openConsensus = async () => {
    if (!runId || !(await flushed())) return;
    const ok = await run('advance', () =>
      runLifecycleService.advance(runId, { target_stage: 'consensus' }),
    )
      .then(() => true)
      .catch(toastFailure(t('extraction', 'errors_advanceFailed')));
    if (ok) await reread();
  };

  const startConsensus = () =>
    ask(
      startConsensusQuestion(kind, { ready: readyCount, expected: expectedReviewerCount, othersLeft: others === 'left' }),
      () => exclusive(openConsensus),
    );

  // "Publish" (arbitrator): publish every agreed value, then
  // consensus → finalized, backend-atomic. Asks when something is missing that
  // the server lets through; a gate refusal toasts.
  const [droppedShown, setDroppedShown] = useState(0);
  const askPublish = (): void | Promise<void> => {
    const text = finalizeQuestion({
      answered: answeredCount,
      expected: expectedReviewerCount,
      // With one person, all of them are.
      singleFiller: reviewerSummary.reviewers.length > 1 ? resolution.singleFillerCount : 0,
      unanswered: args.kind === 'qa' ? args.unanswered : 0,
      dropped: dropped.length,
      unused: drafts.typed.length,
    });
    const choices = dropped.length > 0
      ? [{ label: t('runs', 'finalizeShowDropped'), onSelect: () => setDroppedShown((n) => n + 1), shows: true }]
      : undefined;
    return ask(text && { ...text, others: choices }, () =>
      exclusive(async () => {
        if (!runId) return;
        await publish((drop) => runLifecycleService.approveFinalize(runId, { drop_published: drop }), dropped.length);
      }));
  };

  // A refusal says that the answer was not saved and why, and reads the article again; the editor keeps
  // what was written. Settled by somebody else since this page read it: show that answer, and ask.
  // When no reply came, the run read again says whether it is stored.
  const settle = async ({ coord, seen, answer, stored }: Choice): Promise<void> => {
    if (!runId) return;
    const sent = { instance_id: coord.instanceId, field_id: coord.fieldId, seen_consensus_id: seen, ...answer };
    const failure = await run('consensus', () => runLifecycleService.createConsensus(runId, sent))
      .then(() => null, (err: unknown) => ({ err }));
    if (!failure) {
      stored?.();
      await queryClient.invalidateQueries({ queryKey: runsKeys.detail(runId), exact: true });
      return;
    }
    const noReply = isNoConnection(failure.err);
    const refused = toastFailure(t('consensus', 'answerNotSavedRetry'), t('consensus', noReply ? 'answerMaybeSaved' : 'answerNotSaved'));
    const now = (noReply || isSettledMeanwhile(failure.err)) && !wentElsewhere()
      ? await queryClient.fetchQuery({ queryKey: runsKeys.detail(runId), queryFn: () => readRunView(runId), staleTime: 0 }).catch(() => null)
      : null;
    const key = coordKey(coord.instanceId, coord.fieldId);
    const theirs = now && settledAnswers(now.consensus_decisions, publishedByCoord(now.published_states)).get(key);
    const standing = now?.consensus_decisions.find((d) => d.id === theirs?.id);
    if (noReply && standing && standing.id !== seen && standing.consensus_user_id === currentUserId) {
      stored?.();
      return;
    }
    if (noReply || !theirs || wentElsewhere()) {
      await refused(failure.err);
      return;
    }
    const field = now.entity_types.flatMap((section) => section.fields).find((f) => f.id === coord.fieldId);
    const mine = answer.mode === 'select_existing'
      ? now.decisions.find((d) => d.id === answer.selected_decision_id)?.value
      : answer.value;
    void ask(
      settledMeanwhileQuestion({
        question: field?.label ?? '',
        theirs: answerText(theirs.value, field),
        theirReason: theirs.rationale ?? null,
        mine: answerText(mine, field),
      }),
      () => settle({ coord, seen: theirs.id, answer, stored }),
    );
  };

  const onFinishBlocked = () => {
    showForm();
    const gap = args.goToNextGap();
    const why = ownOwed > 0 ? t('runs', 'finishBlocked').replace('{{count}}', String(ownOwed)) : t('runs', 'publishNothing');
    toast.info(why, gap ? { description: t('runs', 'nextGap').replace('{{field}}', gap.label).replace('{{place}}', gap.place) } : undefined);
  };

  // POST /ready and /reopen need the reviewer capability, which every role but
  // viewer has. Nothing is offered before the first permissions read settles;
  // after a failed one the server decides, so a reviewer can still finish.
  // The review does not use a removed copy, whoever worked on it: no step moves it on.
  const closed = !!runDetail?.removed_duplicate;
  const canReview = permissions.roleKnown
    ? permissions.userRole !== 'viewer'
    : permissions.error !== null;
  const transition: StageTransition | null = closed ? null : buildTransition({
    kind,
    stage,
    canResolveConflicts: permissions.canResolveConflicts,
    canReview,
    others,
    own: { isReady, hasAnswers, left: ownOwed, toKeep: args.unkept.length },
    readyCount,
    consensus: {
      // Nothing filled and nothing resolved: approve-finalize would 400.
      nothingRecorded: reviewerSummary.filledCoords.size === 0 && resolution.resolvedCount === 0,
      conflictCount: resolution.conflictCount,
      requiredGapCount: resolution.requiredGapCount,
    },
    onFinish: askFinish,
    onStartConsensus: startConsensus,
    onApproveFinalize: askPublish,
    onFinishBlocked,
    onApproveBlocked: (reason) => toast.info(reason),
  });

  // ---- Reopen ----
  // For revision: forks a NEW child run seeded from the published values; the
  // session then resolves to it. The open run is the target when it is the
  // finalized one, so the button never silently no-ops while a separate
  // finalized-run lookup is in flight or failed.
  const reopenTargetId = args.finalizedRunId ?? (finalized ? runId : null);
  const published = finalized || (!runId && !!args.finalizedRunId);
  const [reopening, setReopening] = useState(false);
  const forkRevision = async () => {
    if (!reopenTargetId) return;
    setReopening(true);
    await run('reopen', () => runLifecycleService.reopen(reopenTargetId))
      .then(async (child) => {
        await Promise.all([
          invalidateRun(reopenTargetId),
          invalidateRun((child as { id: string }).id),
        ]);
        await refetchSession();
        await refreshReaders?.();
        toast.success(spec.reopenSuccess);
      })
      .catch(toastFailure(spec.reopenError));
    setReopening(false);
  };

  const reopenRevision = () => void ask(reopenRevisionQuestion(), () => exclusive(forkRevision));

  // To extract (arbitrator, consensus only): the SAME run goes back to extract,
  // its consensus work discarded server-side.
  const sendBackToExtract = async () => {
    if (!runId) return;
    await run('reopen-extraction', () => runLifecycleService.reopenExtraction(runId))
      .then(async () => {
        await reread();
        toast.success(spec.reopenSuccess);
      })
      .catch(toastFailure(spec.reopenError));
  };
  const reopenToExtract = () =>
    void ask(reopenToExtractQuestion(kind, resolution.resolvedCount), () => exclusive(sendBackToExtract));

  // ---- Reveal (ADR-0012) ----
  // The persistent project toggle, offered only to a blind manager DURING
  // extract; from consensus on the run-scoped auto-reveal covers it.
  const canReveal =
    permissions.userRole === 'manager' &&
    permissions.isBlindMode &&
    stage === 'extract' &&
    !alone &&
    !runDetail?.peers_revealed;
  const onReveal = () => {
    void setManagerReviewVisibility(projectId ?? '', spec.reviewKind, true)
      // The run view is blinded SERVER-side from this very setting
      // (`caller_can_see_peers`), so the cached payload still hides peer
      // decisions and reports `peers_revealed: false`. Re-reading permissions
      // alone flips `canSeeOthers` while `decisionsByCoord` stays empty, and
      // compare — the thing the reveal is for — never becomes available.
      .then(() => Promise.all([permissions.refresh(), reread()]))
      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
  };

  // ---- Compare view ----
  // Peer values come from the server-blinded run view — offered only when the
  // caller may see peers AND peers exist. The consensus stage's resolve table
  // is the only compare surface there, so the toggle would be a dead control.
  const showPeerIdentity = !!runDetail?.peers_revealed || permissions.canSeeOthers;
  // On a published article a person's own answers stand beside the published ones.
  const answers = [...reviewerSummary.decisionsByCoord.values()].flat();
  const somethingToCompare = answers.some((d) => d.reviewer_id !== currentUserId) || (finalized && !alone && answers.length > 0);
  const compareAvailable = showPeerIdentity && somethingToCompare && !inConsensusStage;

  return {
    kind,
    stage,
    finalized,
    inConsensusStage,
    /** Set when this run is a revision of a finalized one. */
    parentRunId,
    /** Identity-visible callers see "Run by {name}"; blind reviewers stay timestamp-only. */
    showPeerIdentity,
    transition,
    /** The step waiting for an answer, or null. */
    question: asked && asked.runId === runId ? asked.question : null,
    dismissQuestion: () => setAsked(null),
    /** Nobody else works on this article: no word about the others, or about comparing. */
    alone,
    /** Set while the arbitrator may start consensus and the header's primary is something else. */
    startConsensus:
      stage === 'extract' && !alone && !closed && permissions.canResolveConflicts && transition?.onAdvance !== startConsensus
        ? () => void startConsensus()
        : undefined,
    /** Consensus runs without this caller: their answers are locked, and the screen says why. */
    lockedByConsensus: inConsensusStage && !closed && canReview && permissions.roleKnown && !permissions.canResolveConflicts,
    /** Any primary command in flight (the header PrimaryAction spinner). */
    submitting: busy,
    reviewers: { summary: reviewerSummary, profiles: reviewerProfiles, header: reviewersHeader },
    compare: {
      available: compareAvailable,
      // Never strand the user on compare when the toggle disappears.
      active: compareAvailable && compareChosen,
      toggle: () => setCompareChosen((prev) => !prev),
      jumpToDivergence: compareAvailable ? () => setCompareChosen(true) : undefined,
    },
    consensus: {
      resolution,
      /** What was published before the reopen and no answer holds now, and who left it empty; `shown` counts the asks to see it. */
      dropped: { before: publishedBefore, coords: dropped, leftEmptyBy: reviewerSummary.leftEmptyBy, shown: droppedShown },
      onSelectExisting: (coord: Coord, seen: string | null, decisionId: string) =>
        settle({ coord, seen, answer: { mode: 'select_existing', selected_decision_id: decisionId } }),
      onManualOverride: (
        coord: Coord,
        seen: string | null,
        written: { value: unknown; rationale: string },
        stored?: () => void,
      ) =>
        settle({
          coord,
          seen,
          answer: { mode: 'manual_override', value: toConsensusValueEnvelope(written.value), rationale: written.rationale },
          stored,
        }),
      /** What is being written for a question and not used yet. */
      drafts,
      resolving: pendingOp === 'consensus',
    },
    reveal: { canReveal, onReveal },
    reopen: {
      /** The screen shows a published run, whoever is looking. */
      published,
      canReopen: published && canReview && !closed,
      reopening,
      reopenRevision,
      canReopenToExtract: !closed && deriveCanReopenExtraction(permissions.canResolveConflicts, stage),
      reopenToExtract,
    },
  };
}

export type RunLifecycleScreen = ReturnType<typeof useRunLifecycleScreen>;
