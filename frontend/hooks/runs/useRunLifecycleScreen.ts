/**
 * The run lifecycle both run screens share (extraction, quality assessment —
 * ADR-0018: QA mirrors extraction): the run view read, the worklist the
 * screen pages through, and every stage command behind the header —
 * Mark ready, Start consensus, consensus resolution, Approve & finalize
 * (ADR-0015), Reopen for revision and Reopen to extract (ADR-0017) — plus the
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

import { useProjectMembers } from '@/hooks/hitl/useProjectMembers';
import { useExpectedReviewerCount } from '@/hooks/runs/useExpectedReviewerCount';
import { useReviewerSummary, type ReviewerSummary } from '@/hooks/runs/useReviewerSummary';
import { useRunReviewers } from '@/hooks/runs/useRunReviewers';
import { useProjectWorklist } from '@/hooks/shared/useProjectArticlesQuery';
import { useScopeSelection } from '@/hooks/shared/useScopeSelection';
import type { ComparisonPermissions } from '@/hooks/shared/useComparisonPermissions';
import { useGuardedNavigate } from '@/hooks/useLeaveGuard';
import { t } from '@/lib/copy';
import type { ErrorResult } from '@/lib/error-utils';
import { deriveCanReopenExtraction } from '@/lib/extraction/reopenExtraction';
import { isValueEmpty, toConsensusValueEnvelope } from '@/lib/extraction/valueSemantics';
import { nextArticleTarget } from '@/lib/extraction/worklistNav';
import { parseScopeParam, SCOPE_PARAM, withScopeParam } from '@/lib/scope';
import { buildTransition } from '@/lib/runs/buildTransition';
import type { RunGap } from '@/lib/runs/nextGap';
import { deriveConsensusResolution } from '@/lib/runs/reconciliation';
import {
  finalizeQuestion,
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

import { runsKeys, type RunViewResponse } from './types';
import { coordKey } from '@/lib/runs/coord';

// =================== RUN VIEW ===================

/**
 * GET /runs/{id}/view — the aggregate both screens render from. The session
 * open seeds this cache entry, so the view is present on first paint.
 */
export function useRunView(runId: string | null | undefined) {
  return useQuery<RunViewResponse>({
    queryKey: runId ? runsKeys.detail(runId) : runsKeys.disabled,
    queryFn: async () => {
      const result = await fetchRunView(runId ?? '');
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: Boolean(runId),
    staleTime: 30_000,
    retry: 1,
  });
}

// =================== WORKLIST ===================

/**
 * The project's article worklist and the moves through it: the header pager,
 * ⌘K, and where a finished form lands (the next article, or the project tab at
 * end-of-queue). `articleRoute` is the ONE place a screen states its route.
 */
export function useRunWorklist(p: {
  kind: RunScreenKind;
  projectId: string | undefined;
  articleId: string | undefined;
  articleRoute: (articleId: string) => string;
}) {
  // An edit whose save failed asks before the article changes (useRunValues).
  const navigate = useGuardedNavigate();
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
  return {
    articles: scoped.worklist,
    currentArticle: everything.worklist.find((a) => a.id === currentId) ?? null,
    isLoading: selection.status === 'loading' || scoped.isLoading || everything.isLoading,
    error: scoped.error ?? everything.error,
    currentId,
    exitRoute,
    goToArticle: (articleId: string) => navigate(keep(p.articleRoute(articleId))),
    /** Opens the next article, or the project tab after the last one. Returns where it went. */
    goToNextArticle: () => {
      const next = nextArticleTarget(scoped.worklist, currentId);
      navigate(next ? keep(p.articleRoute(next.id)) : exitRoute);
      return next;
    },
    exit: () => navigate(exitRoute),
  };
}

export type RunWorklist = ReturnType<typeof useRunWorklist>;

// =================== LIFECYCLE ===================

type LifecycleOp =
  | 'ready'
  | 'advance'
  | 'consensus'
  | 'approve-finalize'
  | 'reopen'
  | 'reopen-extraction';

interface CommandVariables {
  op: LifecycleOp;
  call: () => Promise<ErrorResult<unknown>>;
}

/** The term only one kind has. */
type KindTerms =
  | { kind: 'extraction' }
  | {
      kind: 'qa';
      /** Required questions in scope that nobody answered: publishing asks first, and never refuses (ADR-0018). */
      unanswered: number;
    };

export type UseRunLifecycleScreenArgs = KindTerms & {
  /**
   * Required questions still empty on the caller's form. Finish waits for them
   * in extraction, whose publish does too; in quality assessment it asks.
   */
  ownLeft: number;
  projectId: string | undefined;
  runId: string | null;
  runDetail: RunViewResponse | undefined;
  permissions: ComparisonPermissions;
  currentUserId: string;
  /** The caller's form, by `coordKey`. */
  values: Record<string, unknown>;
  /** Flush pending autosave; rejects when the flush failed. */
  saveNow: () => Promise<unknown>;
  goToNextArticle: () => { title: string | null } | null;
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
  /** Blocked Finish: goes to the next empty required field and names it. */
  goToNextGap?: () => RunGap | null;
};

const SUBMITTING_OPS: ReadonlySet<LifecycleOp> = new Set(['ready', 'advance', 'approve-finalize']);

interface OpenScreen {
  runId: string | null;
  goToNextArticle: UseRunLifecycleScreenArgs['goToNextArticle'];
}

/** The screen as it is when asked, null once it is closed: a command outlives the render it began in. */
function useCurrentScreen({ runId, goToNextArticle }: OpenScreen): () => OpenScreen | null {
  const ref = useRef<OpenScreen | null>(null);
  useEffect(() => {
    ref.current = { runId, goToNextArticle };
    return () => {
      ref.current = null;
    };
  }, [runId, goToNextArticle]);
  return () => ref.current;
}

const errorMessage = (err: unknown, fallback: string) =>
  (err instanceof Error && err.message) || fallback;

export function useRunLifecycleScreen(args: UseRunLifecycleScreenArgs) {
  const { kind, projectId, runId, runDetail, permissions, currentUserId } = args;
  const { saveNow, goToNextArticle, requiredCoords, refetchSession, refreshReaders } = args;
  const spec = runScreenSpec(kind);
  const queryClient = useQueryClient();
  const currentScreen = useCurrentScreen({ runId, goToNextArticle });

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
  // Role-derived "N of M reviewers" denominator (never the run's inert snapshot).
  const expectedReviewerCount = useExpectedReviewerCount(projectId, reviewerSummary.reviewers.length);
  // Until the members are read the expected count is only the participants, so
  // a ready count over it would mislead ("1/1 ready").
  const membersRead = useProjectMembers(projectId).data !== undefined;
  // Where every coordinate stands: the one source of each count below.
  const resolution = deriveConsensusResolution({
    consensusDecisions: runDetail?.consensus_decisions ?? [],
    publishedCoords: new Set((runDetail?.published_states ?? []).map((p) => coordKey(p.instance_id, p.field_id))),
    divergentCoords: reviewerSummary.divergentCoords,
    decisionCountByCoord: new Map([...reviewerSummary.decisionsByCoord].map(([key, rows]) => [key, rows.length])),
    participantCount: reviewerSummary.reviewers.length,
    requiredCoords,
  });
  const readyCount = runDetail?.ready_count ?? 0;
  const reviewersHeader: RunHeaderValue['reviewers'] = {
    count: reviewerSummary.reviewers.length,
    required: expectedReviewerCount,
    unresolved: resolution.conflictCount,
    toResolve: resolution.needsAttentionCount,
    ...(stage === 'extract' && runDetail && membersRead
      ? { ready: readyCount, readyTotal: Math.max(expectedReviewerCount, readyCount) }
      : {}),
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
  // The stage commands toast their own rejection (e.g. a backend gate refusal).
  const toastFailure = (fallback: string) => (err: unknown) => {
    toast.error(errorMessage(err, fallback));
    return false;
  };

  const [compareChosen, setCompareChosen] = useState(false);

  // ---- The question before a step other people feel ----
  const [question, setQuestion] = useState<RunQuestion | null>(null);
  const ask = (text: Omit<RunQuestion, 'onConfirm'> | null, onConfirm: () => Promise<void>) => {
    if (!text) return onConfirm();
    setQuestion({
      ...text,
      onConfirm: () => {
        setQuestion(null);
        return onConfirm();
      },
    });
    return undefined;
  };

  // The article is settled for this person: open the next one, and say so. A
  // person who went elsewhere meanwhile stays there.
  const moveOn = (done: string) => {
    const now = currentScreen();
    if (now?.runId !== runId) {
      toast.success(done);
      return;
    }
    const next = now.goToNextArticle();
    toast.success(done, {
      description: next
        ? t('runs', 'nextArticle').replace('{{title}}', next.title ?? t('runs', 'untitledArticle'))
        : t('runs', 'backToList'),
    });
  };

  // "Finish" (reviewer): the advisory ready flag — the run stays in EXTRACT and
  // re-editing stays possible; then the next article opens.
  const markReady = async () => {
    if (!runId || !(await flushed())) return;
    const ok = await run('ready', () => runLifecycleService.markReady(runId, { ready: true }))
      .then(() => true)
      .catch(toastFailure(t('extraction', 'errors_markReadyFailed')));
    if (!ok) return;
    await reread();
    moveOn(spec.markReadySuccess);
  };
  const onMarkReady = () => ask(isReady ? null : finishQuestion({ left: args.ownLeft }), markReady);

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
      startConsensusQuestion({ ready: readyCount, expected: Math.max(expectedReviewerCount, readyCount) }),
      openConsensus,
    );

  // "Approve & finalize" (arbitrator): publish every agreed value, then
  // consensus → finalized, backend-atomic. Asks when something is missing that
  // the server lets through; a gate refusal toasts.
  const approveFinalize = async () => {
    if (!runId) return;
    const ok = await run('approve-finalize', () => runLifecycleService.approveFinalize(runId))
      .then(() => true)
      .catch(toastFailure(t('extraction', 'errors_advanceFailed')));
    if (!ok) return;
    await reread();
    moveOn(spec.finalizeSuccess);
  };
  const onApproveFinalize = () =>
    ask(
      finalizeQuestion({
        participants: reviewerSummary.reviewers.length,
        expected: expectedReviewerCount,
        singleFiller: resolution.singleFillerCount,
        unanswered: args.kind === 'qa' ? args.unanswered : 0,
      }),
      approveFinalize,
    );

  // Consensus resolution toasts the refusal (e.g. a value-contract 422) and
  // rejects, so the panel keeps its editor open.
  const resolve = async (body: Parameters<typeof runLifecycleService.createConsensus>[1]) => {
    if (!runId) return;
    await run('consensus', () => runLifecycleService.createConsensus(runId, body)).catch((err: unknown) => {
      toast.error(errorMessage(err, t('consensus', 'overridePublishFailed')));
      throw err;
    });
    await queryClient.invalidateQueries({ queryKey: runsKeys.detail(runId), exact: true });
  };

  const onFinishBlocked = () => {
    // The compare view covers the form: close it first, so the field is there to go to.
    flushSync(() => setCompareChosen(false));
    const gap = args.goToNextGap?.();
    const left = t('runs', 'finishBlocked').replace('{{count}}', String(args.ownLeft));
    toast.info(left, gap ? { description: t('runs', 'nextGap').replace('{{field}}', gap.label).replace('{{place}}', gap.place) } : undefined);
  };

  // POST /ready and /reopen need the reviewer capability, which every role but
  // viewer has. Nothing is offered before the first permissions read settles;
  // after a failed one the server decides, so a reviewer can still finish.
  const canReview = permissions.roleKnown
    ? permissions.userRole !== 'viewer'
    : permissions.error !== null;
  const transition: StageTransition | null = buildTransition({
    kind,
    stage,
    canResolveConflicts: permissions.canResolveConflicts,
    canReview,
    own: { isReady, hasAnswers: Object.values(args.values).some((v) => !isValueEmpty(v)), left: args.kind === 'extraction' ? args.ownLeft : 0 },
    readyCount,
    consensus: {
      // Nothing filled and nothing resolved: approve-finalize would 400.
      nothingRecorded: reviewerSummary.filledCoords.size === 0 && resolution.resolvedCount === 0,
      conflictCount: resolution.conflictCount,
      requiredGapCount: resolution.requiredGapCount,
    },
    onMarkReady,
    onStartConsensus: startConsensus,
    onApproveFinalize,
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

  const reopenRevision = () => void ask(reopenRevisionQuestion(), forkRevision);

  // To extract (arbitrator, consensus only): the SAME run goes back to extract,
  // its consensus work discarded server-side.
  const sendBackToExtract = async () => {
    if (!runId) return;
    await run('reopen-extraction', () => runLifecycleService.reopenExtraction(runId))
      .then(async () => {
        await reread();
        toast.success(spec.reopenToExtractSuccess);
      })
      .catch(toastFailure(spec.reopenError));
  };
  const reopenToExtract = () =>
    void ask(reopenToExtractQuestion(kind, resolution.resolvedCount), sendBackToExtract);

  // ---- Reveal (ADR-0012) ----
  // The persistent project toggle, offered only to a blind manager DURING
  // extract; from consensus on the run-scoped auto-reveal covers it.
  const canReveal =
    permissions.userRole === 'manager' &&
    permissions.isBlindMode &&
    stage === 'extract' &&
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
  const peersVisible = spec.compareHonoursRunReveal ? showPeerIdentity : permissions.canSeeOthers;
  const compareAvailable =
    peersVisible && reviewerSummary.decisionsByCoord.size > 0 && !inConsensusStage;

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
    question,
    dismissQuestion: () => setQuestion(null),
    /** Set while the arbitrator may start consensus and the header's primary is something else. */
    startConsensus:
      stage === 'extract' && permissions.canResolveConflicts && transition?.onAdvance !== startConsensus
        ? () => void startConsensus()
        : undefined,
    /** Consensus runs without this caller: their answers are locked, and the screen says why. */
    lockedByConsensus: inConsensusStage && canReview && permissions.roleKnown && !permissions.canResolveConflicts,
    /** Any primary command in flight (the header PrimaryAction spinner). */
    submitting: pendingOp !== null && SUBMITTING_OPS.has(pendingOp),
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
      onSelectExisting: (p: { instanceId: string; fieldId: string; decisionId: string }) =>
        resolve({
          instance_id: p.instanceId,
          field_id: p.fieldId,
          mode: 'select_existing',
          selected_decision_id: p.decisionId,
        }),
      onManualOverride: (p: { instanceId: string; fieldId: string; value: unknown; rationale: string }) =>
        resolve({
          instance_id: p.instanceId,
          field_id: p.fieldId,
          mode: 'manual_override',
          value: toConsensusValueEnvelope(p.value),
          rationale: p.rationale,
        }),
      resolving: pendingOp === 'consensus',
    },
    reveal: { canReveal, onReveal },
    reopen: {
      /** The screen shows a published run, whoever is looking. */
      published,
      canReopen: published && canReview,
      reopening,
      reopenRevision,
      canReopenToExtract: deriveCanReopenExtraction(permissions.canResolveConflicts, stage),
      reopenToExtract,
    },
  };
}

export type RunLifecycleScreen = ReturnType<typeof useRunLifecycleScreen>;
