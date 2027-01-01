/**
 * The autosave queue under ``useRunValues`` (its only caller): persists a
 * ``coordKey``-keyed value map on a Run with a state machine and lifecycle
 * handlers that survive route changes, tab closes, and visibility switches.
 * Each dirty coordinate goes to the injected ``writeValue`` — the run values'
 * guarded per-reviewer ``edit`` decision — and only in the editable
 * ``extract`` stage.
 *
 * State machine:
 *   - ``idle``    nothing dirty, no save in flight
 *   - ``dirty``   user typed (or adopted an AI version); debounce armed
 *   - ``saving``  POST(s) in flight to /decisions
 *   - ``saved``   last save acknowledged; ``lastSavedAt`` updated
 *   - ``error``   last save failed; retries on the next keystroke, when the
 *     browser is back online, and by itself after a growing delay. ``unsaved``
 *     stays true from the failure until a save succeeds, so the leave guard
 *     does not let go while a retry is in flight. Not retried when the
 *     refusal is final (``isFinal``). An answer in an entry that somebody
 *     removed is no failure: it is given up, and the others go on.
 *
 * Survivability:
 *   - ``useEffect`` cleanup on unmount fires ``performSave`` so a
 *     route change mid-debounce does not drop the pending write.
 *   - ``pagehide`` (mobile-safe, fires on tab close + bfcache) and
 *     ``visibilitychange`` -> "hidden" both trigger an immediate flush.
 *   - All POSTs go out with ``keepalive: true`` so the OS keeps the
 *     request alive past page unload (works on iOS Safari where
 *     ``beforeunload`` is ignored).
 *
 * Diff-aware: only coords whose [value, AI-link] fingerprint changed since
 * the last successful save (or the hydrated baseline) are written, so the
 * append-only tables don't accumulate one duplicate row per debounce tick.
 *
 * Concurrent ``performSave`` invocations are serialized: a save triggered
 * while another is in flight waits for the first batch, recomputes the
 * dirty diff, and writes any trailing edits.
 *
 * Not a TanStack Query mutation: invalidating ``runs.detail(runId)`` on
 * every debounced tick would trigger a ``GET /runs/{id}`` round-trip per
 * save, which the form doesn't need — local state already shows the typed
 * value and the next natural refetch picks up the freshly written decisions.
 */

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ApiError } from '@/integrations/api/client';
import type { WriteProposalParams } from '@/services/extractionRunService';
import { t } from '@/lib/copy';
import { extractValueForSave } from '@/lib/validations/selectOther';
import { fingerprintCoord, selectDirtyEntries, type Baseline, type Written } from '@/lib/extraction/autosaveDirty';
import { coordKey, parseCoordKey } from '@/lib/runs/coord';
import { finalSaveText, isEntryRemoved } from '@/lib/runs/refusedSave';

/** A write that trying again cannot mend; its message is the sentence the person reads. */
export class SaveRefused extends Error {}

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface UseAutoSaveProposalsProps {
  runId: string | null | undefined;
  values: Record<string, unknown>;
  enabled?: boolean;
  /** Debounce delay in ms (default 600). */
  debounceMs?: number;
  /**
   * Active run stage. Autosave writes only in the editable ``'extract'``
   * stage (see ``isWritableStage``); every other value — including
   * ``undefined`` — is inert. Both screens pass the run's live stage.
   */
  stage?: string | null;
  /**
   * What is stored per ``coordKey``, as the form last knew it: value, AI link
   * and the decision that holds them (``head``). A coord that equals it counts
   * as saved, so opening a run never re-POSTs loaded values, while a change of
   * the link alone is still recorded.
   */
  baseline?: Baseline;
  /**
   * ``coordKey`` → the caller's head link while the head still matches the
   * value (``useRunValues``). It is read only by the dirty fingerprint. The
   * writer decides the link it sends and resolves with the link this map will
   * hold for the written draft, and the queue acknowledges ``[draft, that link]``.
   */
  linkByKey?: Record<string, string>;
  /**
   * Writes one dirty coordinate and resolves with the AI link ``linkByKey``
   * will derive for ``params.draft`` once the decision is recorded; rejects
   * when the write failed.
   */
  writeValue: (params: WriteProposalParams) => Promise<string | null>;
  /** Optional authenticated workspace lifetime; never sent to the API. */
  scopeKey?: object;
  /** Try a failed save again without the person (default true). */
  retryFailed?: boolean;
  /** Told of unsaved answers that left ``values``: nothing can save them any more. */
  onDropped?: (keys: string[]) => void;
}

export interface UseAutoSaveProposalsReturn {
  saveState: SaveState;
  lastSavedAt: Date | null;
  error: string | null;
  hasUnsavedChanges: boolean;
  /** A save failed and nothing succeeded since: leaving the article would lose the edit. */
  unsaved: boolean;
  /** *Leave without saving*: nothing is sent by itself any more, until the person types on. */
  discard: () => void;
  /** Cancel any pending debounce and POST every dirty coord immediately. */
  saveNow: (scope?: { instanceId: string; fieldId: string }) => Promise<void>;
  /** Explicit decisions share autosave's queue, including lifecycle flushes. */
  runExclusive: (operation: () => Promise<void>) => Promise<void>;
  acknowledge: (key: string, value: unknown, link?: string | null) => void;
}

/**
 * ``'extract'`` is the single stage at which autosave writes — the backend
 * rejects a decision write past it (HTTP 400 ``run stage is consensus, not
 * in ['extract']``), which used to surface as a spurious "Error saving data
 * automatically" toast the moment a consolidated run was opened. A
 * ``null``/``undefined`` stage is inert too (D8): the pre-D8 legacy QA flow
 * that omitted ``stage`` to reach the human /proposals fallback is gone.
 * One predicate shared by the dirty badge, the debounce, and the write path.
 */
function isWritableStage(stage?: string | null): boolean {
  return stage === 'extract';
}

/**
 * Acknowledgments — what this client has successfully written — tagged with
 * the run they describe. Coord keys are NOT run-scoped: ``extraction_instances``
 * has no ``run_id`` (it is keyed by (article_id, template_id)), and
 * ``POST /runs/{id}/reopen`` seeds the child run with the parent's
 * ``instance_id`` verbatim, while both full-screen pages swap ``activeRunId``
 * in place rather than remounting this hook.
 */
interface AckCache {
  scopeKey?: object;
  runId: string | null | undefined;
  byKey: Record<string, Written>;
}

const NO_BASELINE: Baseline = {};
const NO_ACKS: Record<string, Written> = {};

/** How the saving of ONE run stands, tagged like ``AckCache``: another run's failure is not this one's. */
interface SaveStatus {
  scopeKey?: object;
  runId: string | null | undefined;
  state: SaveState;
  lastSavedAt: Date | null;
  error: string | null;
  /** Failures in a row since the last save that worked. */
  failures: number;
  /** The last failure cannot be mended by trying again (``isFinal``). */
  final?: boolean;
}

/** The person may not write here any more (403: they left the project, or are a viewer now), or the run
 * is gone (404): no later try of ANY answer can work. What ends one answer alone (``isEntryRemoved``) is
 * not in here; every other status is tried again. */
const isFinal = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 403 || error.status === 404);

const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 60_000;

export function useAutoSaveProposals(
  props: UseAutoSaveProposalsProps,
): UseAutoSaveProposalsReturn {
  const { runId, values, enabled = true, debounceMs = 600, stage, baseline = NO_BASELINE, linkByKey, writeValue: write, retryFailed = true } =
    props;

  const fresh: SaveStatus = { runId, scopeKey: props.scopeKey, state: 'idle', lastSavedAt: null, error: null, failures: 0 };
  const [filedStatus, setStatus] = useState<SaveStatus>(fresh);
  const status = filedStatus.runId === runId && filedStatus.scopeKey === props.scopeKey ? filedStatus : fresh;
  const patchStatus = (
    run: Pick<SaveStatus, 'runId' | 'scopeKey'>,
    patch: Partial<Omit<SaveStatus, 'runId' | 'scopeKey'>>,
  ) =>
    setStatus((prev) => ({
      ...(prev.runId === run.runId && prev.scopeKey === run.scopeKey
        ? prev
        : { state: 'idle', lastSavedAt: null, error: null, failures: 0 }),
      ...run,
      ...patch,
    }));
  // The same count, readable when a save ends, and what was said: once, until it is something else.
  const failuresRef = useRef(0);
  const toldRef = useRef('');
  // Nothing tries again once the article is closed, so nothing may say it does.
  const onScreenRef = useRef(true);
  const promiseRef = useRef<string | number | undefined>(undefined);
  const takeBackPromise = () => {
    if (promiseRef.current !== undefined) toast.dismiss(promiseRef.current);
    promiseRef.current = undefined;
  };
  useEffect(() => {
    onScreenRef.current = true;
    return () => {
      onScreenRef.current = false;
    };
  }, []);

  // Refs mirror the latest props so lifecycle handlers (pagehide,
  // unmount cleanup) read fresh values without closing over a stale
  // render snapshot. Written in an effect (refs must not be written
  // during render) — declared before the effects below so they always
  // read the current commit's values.
  const valuesRef = useRef(values);
  const runIdRef = useRef(runId);
  const scopeKeyRef = useRef(props.scopeKey);
  const enabledRef = useRef(enabled);
  const stageRef = useRef(stage);
  const baselineRef = useRef(baseline);
  const linkByKeyRef = useRef<Record<string, string>>(linkByKey ?? {});
  // What this client wrote, read by the sync below; ``acksFor`` hands it out per run.
  const ackRef = useRef<AckCache>({ runId, scopeKey: props.scopeKey, byKey: {} });
  useEffect(() => {
    // The refs still hold the last commit: what was unsaved there and is gone now.
    const before = valuesRef.current;
    const sameRun = runIdRef.current === runId && scopeKeyRef.current === props.scopeKey;
    if (sameRun && enabledRef.current && isWritableStage(stageRef.current) && Object.keys(before).some((key) => !(key in values))) {
      const ack = ackRef.current;
      const acks = ack.runId === runId && ack.scopeKey === props.scopeKey ? ack.byKey : NO_ACKS;
      const dropped = selectDirtyEntries(before, acks, baselineRef.current, linkByKeyRef.current)
        .map(([key]) => key)
        .filter((key) => !(key in values));
      if (dropped.length > 0) props.onDropped?.(dropped);
    }
    valuesRef.current = values;
    runIdRef.current = runId;
    scopeKeyRef.current = props.scopeKey;
    enabledRef.current = enabled;
    stageRef.current = stage;
    baselineRef.current = baseline;
    linkByKeyRef.current = linkByKey ?? {};
  });

  const revisionsRef = useRef<Record<string, number>>({});

  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ackState, setAckState] = useState<AckCache>({ runId, scopeKey: props.scopeKey, byKey: {} });
  // React state is async, so ``saveState === 'saving'`` cannot be used
  // as a synchronous lock across overlapping ``performSave`` invocations.
  const activeSavePromiseRef = useRef<Promise<boolean> | null>(null);

  // Hand out the acknowledgments for ONE run. A cache filed under another run
  // is not an answer about this one, so it reads as empty — the run switch IS
  // the cache miss. Swapping (rather than clearing in place) also hands the
  // outgoing object intact to any save already holding it, so an in-flight
  // batch keeps acknowledging against the run it addressed. Never called
  // during render (refs must not be written there) — the render path reads
  // ``acks`` below.
  const acksFor = (forRunId: string | null | undefined): Record<string, Written> => {
    if (ackRef.current.runId !== forRunId || ackRef.current.scopeKey !== scopeKeyRef.current) {
      ackRef.current = { runId: forRunId, scopeKey: scopeKeyRef.current, byKey: {} };
    }
    return ackRef.current.byKey;
  };

  const computeDirtyEntries = (): Array<[string, unknown]> =>
    selectDirtyEntries(
      valuesRef.current,
      acksFor(runIdRef.current),
      baselineRef.current,
      linkByKeyRef.current,
    );

  // The values the person chose to leave unsaved; typing on makes new ones.
  const discardedRef = useRef<Record<string, unknown> | null>(null);

  /** ``asked``: a person waits for the result, so a failure is told again. */
  const performSave = (scope?: { instanceId: string; fieldId: string }, asked = false): Promise<boolean> => {
    if (!asked && discardedRef.current === valuesRef.current) return Promise.resolve(true);
    const revisions = { ...revisionsRef.current };
    // Capture the save context SYNCHRONOUSLY at invocation. The run-switch
    // flush below runs in an effect cleanup; by the time the deferred
    // microtask executes, the ref-sync effect has already re-pointed the
    // refs at the NEW run, so reading them lazily would drop the old run's
    // pending edit (or worse, POST it against the new run). The dirty diff
    // itself is still computed after any in-flight batch settles, against
    // ``runAcks`` below.
    const currentRunId = runIdRef.current;
    const currentScopeKey = scopeKeyRef.current;
    const currentRun = { runId: currentRunId, scopeKey: currentScopeKey };
    const isCurrent = () =>
      onScreenRef.current && runIdRef.current === currentRunId && scopeKeyRef.current === currentScopeKey;
    const currentEnabled = enabledRef.current;
    const currentStage = stageRef.current;
    const currentValues = valuesRef.current;
    const currentBaseline = baselineRef.current;
    const currentLinkByKey = linkByKeyRef.current;
    // Captured by identity, never copied: this object IS the run's
    // acknowledgment set, so a queued save sees the in-flight batch's writes
    // and a run switch leaves it behind with the run it addressed.
    const runAcks = acksFor(currentRunId);

    // Serialize concurrent saves: wait for any in-flight batch, swallowing
    // its error (the owner invocation surfaces it; queued calls still retry
    // dirty values that weren't acknowledged).
    const waitForActive = activeSavePromiseRef.current
      ? activeSavePromiseRef.current.catch(() => undefined)
      : Promise.resolve();

    const savePromise: Promise<boolean> = waitForActive.then(() => {
      // Skip when there's no run, autosave is disabled, or the run stage
      // does not accept writes (consensus/finalized/pending). The stage
      // guard here also protects the flush paths (unmount, pagehide,
      // visibilitychange) so a consolidated run never fires a doomed POST.
      if (
        !currentRunId ||
        !currentEnabled ||
        !isWritableStage(currentStage)
      ) {
        // An edit that failed while the run still took answers can never be stored now.
        const lost = isCurrent() && failuresRef.current > 0;
        if (lost && asked) toast.error(t('extraction', 'reviewDecisionTooLate'));
        return !lost;
      }

      const dirty = selectDirtyEntries(
        currentValues,
        runAcks,
        currentBaseline,
        currentLinkByKey,
      );
      const scopedDirty = dirty.filter(([key]) =>
        (!scope || key === coordKey(scope.instanceId, scope.fieldId)) &&
        (revisions[key] ?? 0) === (revisionsRef.current[key] ?? 0));
      if (scopedDirty.length === 0) {
        // The edit that failed was taken back: nothing is owed any more.
        if (dirty.length === 0 && isCurrent() && failuresRef.current > 0) {
          failuresRef.current = 0;
          patchStatus(currentRun, { state: 'idle', error: null, failures: 0 });
        }
        return true;
      }

      if (isCurrent()) patchStatus(currentRun, { state: 'saving', error: null });

      // ``Promise.allSettled`` so a single failed write does not abort the
      // others mid-flight; otherwise their ``runAcks`` updates race the
      // error path and leave the diff map inconsistent.
      const batchPromise = Promise.allSettled(
        scopedDirty.map(([key, valueData]) => {
          const {instanceId, fieldId} = parseCoordKey(key);
          const {
            value: actualValue,
            unit,
            isOther,
            absentReason,
          } = extractValueForSave(valueData);
          const writeValue = isOther
            ? actualValue
            : unit !== null && unit !== undefined
              ? { value: actualValue, unit }
              : actualValue;
          const normalized =
            writeValue === '' || writeValue === undefined ? null : writeValue;
          // One write path (D8): a per-reviewer ``edit`` decision, for both
          // run kinds — the run view's reviewer-scoped read
          // (``current_values``) holds on extraction AND QA. The stage gate
          // lives in ``isWritableStage`` above.
          return write({
            runId: currentRunId,
            instanceId,
            fieldId,
            normalizedValue: normalized,
            absentReason,
            draft: valueData,
          }).then((link) => {
            // Acknowledge the draft with the link the writer resolved with —
            // the one ``linkByKey`` derives once the decision is recorded — so
            // the write never re-dirties its own coord, and a later link-only
            // change still does.
            runAcks[key] = { print: fingerprintCoord(valueData, link), over: currentBaseline[key]?.head };
            return true;
          }, (error: unknown) => {
            // Its entry is gone: this answer is owed no more, and was not saved.
            if (!isEntryRemoved(error)) throw error;
            runAcks[key] = { print: fingerprintCoord(valueData, currentLinkByKey[key]), over: currentBaseline[key]?.head };
            return false;
          });
        }),
      ).then((results) => {
        // Mirror the diff map into state — partial successes updated the
        // ref even when some writes failed. Tagged with the run these writes
        // addressed, so a straggler from the outgoing run cannot make the
        // badge vouch for the new one (the render view filters on it).
        if (isCurrent()) setAckState({ runId: currentRunId, scopeKey: currentScopeKey, byKey: { ...runAcks } });

        // Any acknowledged write moved the server, so the save clock advances
        // even when a sibling failed: server-DERIVED reads key off it (the QA
        // overall banner via useRefetchOnSave), and parking it on a partial
        // failure meant a domain judgment that reached the server never showed
        // up in the computed overall. The error surface is untouched —
        // SaveStatusBadge returns on `saveState === 'error'` before it reads
        // the timestamp.
        if (isCurrent() && results.some((r) => r.status === 'fulfilled' && r.value)) patchStatus(currentRun, { lastSavedAt: new Date() });

        const failures = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        if (failures.length > 0) {
          const reasons = failures.map((f): unknown => f.reason);
          const first =
            reasons.find(isFinal) ?? reasons.find((reason) => reason instanceof SaveRefused) ?? reasons[0];
          throw first instanceof Error ? first : new Error(String(first ?? 'unknown'));
        }

        if (isCurrent()) {
          failuresRef.current = 0;
          patchStatus(currentRun, { state: 'saved', failures: 0 });
        }
      });

      return batchPromise.then(
        () => true,
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          console.error('Auto-save error:', err);
          if (isCurrent()) {
            const final = isFinal(err);
            const told =
              err instanceof SaveRefused ? message : final ? finalSaveText(err) : t('extraction', 'errors_autoSaveFailed');
            if (asked || failuresRef.current === 0 || told !== toldRef.current) promiseRef.current = toast.error(told);
            toldRef.current = told;
            failuresRef.current += 1;
            patchStatus(currentRun, { error: message, state: 'error', failures: failuresRef.current, final });
          } else {
            // The flush of an article already left: nothing on screen shows it.
            takeBackPromise();
            toast.error(t('runs', 'saveFailedElsewhere'));
          }
          // Resolve to `false` (not reject) so fire-and-forget callers
          // (debounce / unmount / pagehide) never raise an unhandled
          // rejection; `saveNow` reads this flag and rejects for callers that
          // gate a run-stage advance on a successful flush.
          return false;
        },
      );
    }).finally(() => {
      if (activeSavePromiseRef.current === savePromise) {
        activeSavePromiseRef.current = null;
      }
    });

    activeSavePromiseRef.current = savePromise;
    return savePromise;
  };

  // (1) Debounced save on values change. The cleanup clears the timer
  // when ``values`` changes so the next keystroke restarts the
  // countdown; the dedicated unmount-flush effect below handles the
  // route-change case.
  // The badge flips to 'dirty' as soon as a render sees newly-typed
  // entries — adjusted during render (the effect below only schedules the
  // debounce). Keyed by content, not identity: callers may rebuild the
  // values map every render, and an identity-keyed adjustment would
  // re-render forever.
  // The content key includes the link map (D0): a link-only adoption on an
  // unchanged value must flip the badge and schedule a save like a keystroke.
  const valuesKey = JSON.stringify([values, linkByKey ?? {}]);
  const [prevValuesKey, setPrevValuesKey] = useState(valuesKey);
  // Render-safe view of the acknowledgments: a mirror filed under another run
  // reads empty, so the badge never vouches for this run using the previous
  // one's writes. Derived, so it is already correct in the render that swaps
  // the run — no reset commit, no window where ref and state disagree.
  const acks = ackState.runId === runId && ackState.scopeKey === props.scopeKey ? ackState.byKey : NO_ACKS;
  if (valuesKey !== prevValuesKey) {
    setPrevValuesKey(valuesKey);
    if (
      enabled &&
      runId &&
      isWritableStage(stage) &&
      selectDirtyEntries(
        values,
        acks,
        baseline,
        linkByKey ?? {},
      ).length > 0
    ) {
      patchStatus({ runId, scopeKey: props.scopeKey }, { state: 'dirty' });
    }
  }

  useEffect(() => {
    if (!enabled || !runId || !isWritableStage(stage)) return;

    const dirty = computeDirtyEntries();
    if (dirty.length === 0) return;

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void performSave();
    }, debounceMs);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [
    values,
    linkByKey,
    enabled,
    runId,
    stage,
    debounceMs,
    performSave,
    computeDirtyEntries,
  ]);

  // (2) Flush pending edits on UNMOUNT, on an IN-PLACE RUN SWITCH and when the
  // run moves on to another STAGE: the server then refuses them, and the person
  // is told instead of finding an answer gone.
  // The article pagers (#657/#671) navigate without unmounting this
  // hook's owner, so an unmount-only flush dropped the armed debounce's
  // edit. ``runId`` in the deps makes the cleanup fire on both paths;
  // the cleanup runs before the ref-sync effect above re-runs, so the
  // flush still reads the OLD run's id, values, stage and baselines
  // from the refs by construction. React doesn't await async cleanups,
  // but ``keepalive: true`` on the POST(s) lets the browser carry the
  // request through the route change / page unload.
  useEffect(() => {
    return () => {
      void performSave();
    };
  }, [performSave, runId, stage, props.scopeKey]);

  // Failures are counted per run.
  useEffect(() => {
    failuresRef.current = 0;
  }, [runId, props.scopeKey]);

  // (2b) A failed save is tried again without the person: when the browser is
  // back online, and after a delay that doubles up to a minute.
  const failed = retryFailed && isWritableStage(stage) && status.state === 'error' && !status.final;
  useEffect(() => {
    if (!failed) return undefined;
    const retry = () => void performSave();
    const delay = Math.min(RETRY_FIRST_MS * 2 ** (status.failures - 1), RETRY_MAX_MS);
    const timer = setTimeout(retry, delay);
    window.addEventListener('online', retry);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [failed, status.failures, performSave]);

  // (3) Survive tab close + mobile background. ``pagehide`` is the
  // cross-platform unload signal; ``beforeunload`` is unreliable on
  // iOS Safari and bfcache-eligible pages. ``visibilitychange`` -> hidden
  // catches the "user switched tabs" case before any unload event.
  useEffect(() => {
    const flush = () => {
      void performSave();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [performSave]);

  const saveNow = async (scope?: { instanceId: string; fieldId: string }): Promise<void> => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = undefined;
    }
    const ok = await performSave(scope, true);
    if (!ok) {
      // Reject so callers that gate a run-stage advance on a successful flush
      // (onMarkReady / onOpenConsensus `.catch(() => false)`) actually block
      // instead of advancing past unsaved edits.
      throw new Error('autosave failed');
    }
  };

  // Re-evaluate the dirty diff whenever ``values`` changes (user typed)
  // or a save acknowledges (``ackState`` advances). Computed from
  // render-safe state — never from the mutable refs.
  const hasUnsavedChanges =
    selectDirtyEntries(
      values,
      acks,
      baseline,
      linkByKey ?? {},
    ).length > 0;

  const acknowledge = (key: string, value: unknown, link?: string | null) => {
    revisionsRef.current[key] = (revisionsRef.current[key] ?? 0) + 1;
    const byKey = acksFor(runId);
    byKey[key] = { print: fingerprintCoord(value, link), over: baselineRef.current[key]?.head };
    valuesRef.current = { ...valuesRef.current, [key]: value };
    linkByKeyRef.current = { ...linkByKeyRef.current };
    if (link) linkByKeyRef.current[key] = link;
    else delete linkByKeyRef.current[key];
    setAckState({runId, scopeKey: props.scopeKey, byKey: {...byKey}});
    patchStatus({ runId, scopeKey: props.scopeKey }, { lastSavedAt: new Date() });
  };

  const runExclusive = (operation: () => Promise<void>): Promise<void> => {
    const pending = activeSavePromiseRef.current ?? Promise.resolve(true);
    const result = pending.then(ok => ok ? operation() : Promise.reject(new Error('autosave failed')));
    const tracked = result.then(() => true, () => false);
    activeSavePromiseRef.current = tracked;
    void tracked.then(() => {
      if (activeSavePromiseRef.current === tracked) activeSavePromiseRef.current = null;
    });
    return result;
  };

  return {
    saveState: status.state,
    lastSavedAt: status.lastSavedAt,
    error: status.error,
    // A published article shows what was published: the edit is no longer there to lose.
    unsaved: status.failures > 0 && stage !== 'finalized',
    discard: () => {
      discardedRef.current = valuesRef.current;
      takeBackPromise();
    },
    hasUnsavedChanges,
    saveNow,
    acknowledge,
    runExclusive,
  };
}
