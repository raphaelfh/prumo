/**
 * The run screen's values: what the form shows and how it is written, for
 * BOTH run kinds (extraction, quality assessment). One invariant, stated once:
 *
 *  - `extract` / `consensus` — the form shows the caller-scoped current value
 *    per coordinate (`runDetail.current_values`: own decisions over own human
 *    proposals, resolved server-side; a `reject` clears). What a reopened
 *    article published before is `publishedBefore`, shown beside the field and
 *    an answer only once the caller keeps it (`keepPublished`).
 *  - `finalized` — the form shows published truth (`published_states`) and
 *    nothing else (spec 2026-07-02 D3); every refetch replaces it.
 *  - any other stage, no run, or no signed-in caller — an empty form.
 *  - A refetch of the SAME run for the SAME caller brings newer answers (the
 *    caller's other tab) to the coordinates nobody changed here; a local edit
 *    stays and remembers the decision it started from (`lib/runs/runForm.ts`).
 *    Another run or another caller replaces the form outright — the old run's
 *    pending edit is carried by the autosave's run-keyed flush, never by state
 *    bleeding into the new run.
 *  - Where the caller's answers are not taken any more (consensus, a viewer, a
 *    removed article) the form shows what is stored; what was typed and never
 *    stored is `refused`.
 *  - An entry removed from the run takes its coordinates out of the form. A write
 *    that meets the removal first says so and reads the run again.
 *
 * Writes are per-reviewer `edit` decisions on `/runs/{id}/decisions`, only in
 * `extract`, each guarded on the decision the answer started from
 * (`expected_current_decision_id`, null where there was none). Typing autosaves through the debounced
 * queue (`useAutoSaveProposals`); accepting an AI proposal is an explicit
 * decision carrying `proposal_record_id`, shared by both kinds, with local
 * undo/redo. A typed edit keeps the head's AI link: it carries the head
 * decision's `proposal_record_id` when the draft is not empty (`isValueEmpty`)
 * and that id is a `source=ai` proposal of this run view (spec 2026-10-30 §11
 * row 2). A 409 on what was typed — or a 400 after the run left `extract` — freezes the
 * session's writes, which reads as a failed save, until `resumeDraftAfterConflict` re-reads
 * authority. A 409 on a step (accept, undo, redo) loses nothing typed: the newer answer is
 * shown, and the person goes on. The
 * AI link of a coordinate is never inferred from suggestion status: it is the
 * caller's latest decision on it, when that decision still matches the value.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { SaveRefused, useAutoSaveProposals } from '@/hooks/runs/useAutoSaveProposals';
import { useRemovedEntryNotice } from '@/hooks/runs/useRemovedEntryNotice';
import { runsKeys, type ReviewerDecisionResponse, type RunViewResponse } from '@/hooks/runs/types';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { ApiError } from '@/integrations/api/client';
import { t } from '@/lib/copy';
import { acceptedProposal, mergeConfirmedRows, reversalPayload, reviewerCoordinateHistory, reviewerHistoriesByCoord } from '@/lib/extraction/proposalDecisionState';
import { unkeptPublished } from '@/lib/runs/unkeptPublished';
import { currentValuesToValuesMap, publishedBeforeMap } from '@/lib/extraction/publishedValues';
import { isValueEmpty, toConsensusValueEnvelope, valueAbsentReason } from '@/lib/extraction/valueSemantics';
import { dispatchValueUpdates } from '@/lib/extraction/valueUpdates';
import { coordKey, parseCoordKey, type Coord } from '@/lib/runs/coord';
import { continueOver, hydrate, overtaken, readRun, sameValue, storedForm, type Known, type RunForm } from '@/lib/runs/runForm';
import { isArticleRemoved, isEntryRemoved } from '@/lib/runs/refusedSave';
import { decisionMatchesVersion } from '@/lib/runs/valueEquality';
import { appendReviewerDecision, keepPublishedValues, type WriteProposalParams } from '@/services/extractionRunService';
import { fetchRunView } from '@/services/runLifecycleService';

/** An AI proposal the caller accepts (or, when it is the accepted one, reverses). */
export interface RunValueProposal extends Coord {
  id: string;
  value: unknown;
  allowsNoInformation?: boolean;
}

export interface UseRunValuesArgs {
  /** The run view the screen renders; undefined while it loads. */
  runDetail: RunViewResponse | undefined;
  currentUserId: string | null;
  /** The caller may write (a viewer never does); the stage gate is the hook's own. */
  enabled: boolean;
  /** Autosave debounce in ms (default 600). */
  debounceMs?: number;
}

/** `closed`: the article was removed. `conflict`: the review authority disagrees (409, moved head, run left extract); `told`: refused, and a
 * toast has said why; `failed`: anything else. */
type Outcome = 'saved' | 'closed' | 'conflict' | 'told' | 'failed';
/** `value`/`proposalRecordId` are the action itself, so an undone action can be redone verbatim;
 * `predecessor`/`predecessorLink` are what undo restores. */
interface LocalDecision extends Coord { id: string; expectedId: string; predecessorId: string | null; predecessor: Record<string, unknown>; predecessorLink: string | null; value: Record<string, unknown>; proposalRecordId: string | null }
/** The head a local action replaced: its id, value and AI link. */
type Prior = {id: string | null; value: Record<string, unknown>; link: string | null};
const priorOf = (history: readonly ReviewerDecisionResponse[]): Prior =>
  ({id: history.at(-1)?.id ?? null, value: history.at(-1)?.value ?? {value: null}, link: history.at(-1)?.proposal_record_id ?? null});
/** The in-flight decision; `proposalId` is null for undo/redo. */
interface PendingDecision extends Coord { proposalId: string | null }

const EMPTY_VALUES: Record<string, unknown> = {};
const NO_DECISIONS: readonly ReviewerDecisionResponse[] = [];

const isConflict = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 409 && error.code === 'DECISION_CONFLICT';

export function useRunValues(args: UseRunValuesArgs) {
  const {runDetail, currentUserId, enabled} = args;
  const runId = runDetail?.run.id ?? null;
  const stage = runDetail?.run.stage;
  const decisions = runDetail?.decisions ?? NO_DECISIONS;
  const queryClient = useQueryClient();

  // ---- Hydration (render-phase; this render already uses the hydrated form) ----
  const read = useMemo(() => readRun(runDetail, currentUserId), [runDetail, currentUserId]);
  const scope = `${currentUserId ?? ''}/${runId ?? ''}`;
  const [lastForm, setForm] = useState<RunForm>(() => hydrate(null, scope, read));
  const form = lastForm.scope === scope && lastForm.read === read ? lastForm : hydrate(lastForm, scope, read);
  if (form !== lastForm) setForm(form);
  const values = form.values;
  const publishedBefore = useMemo(
    () => (runDetail?.run.stage === 'extract' ? publishedBeforeMap(runDetail) : EMPTY_VALUES), [runDetail]);
  const unkept = unkeptPublished(publishedBefore, key => !isValueEmpty(values[key]));

  // The coordinates a read changed flash in the form (useJustUpdatedValue).
  useEffect(() => {
    if (form.updated.length === 0) return;
    const frame = requestAnimationFrame(() => dispatchValueUpdates(form.updated));
    return () => cancelAnimationFrame(frame);
  }, [form.updated]);

  const updateValue = (instanceId: string, fieldId: string, value: unknown) => {
    const key = coordKey(instanceId, fieldId);
    setForm(prev => ({...prev, values: {...prev.values, [key]: value}}));
  };

  // Before the autosave: its report of a dropped answer needs the entry's place.
  const notice = useRemovedEntryNotice(runDetail, form);

  // ---- Decision session: one per (caller, run) ----
  const [session, setSession] = useState({scope});
  if (session.scope !== scope) setSession({scope});
  const scopeRef = useRef(session);
  const valuesRef = useRef(values);
  /** What is stored, as each session last knew it. Written with every confirmation too, so a save queued
   * behind it starts from it, also when its article was left meanwhile. */
  const knownRef = useRef(new WeakMap<object, Record<string, Known>>());
  /** The answers each session sent and got no word about: any of them may be the stored one. */
  const unsureRef = useRef(new WeakMap<object, Map<string, unknown[]>>());
  const reviewerRef = useRef(currentUserId);
  const stackRef = useRef<LocalDecision[]>([]);
  const redoRef = useRef<LocalDecision[]>([]);
  const lockRef = useRef(false);
  /** The sessions a conflict stopped, with what it was. */
  const blockedSessionsRef = useRef(new WeakMap<object, string>());
  const decisionsRef = useRef(decisions);
  // The run's AI proposal ids: only these propagate from a head decision into a typed edit.
  const aiProposalIds: ReadonlySet<string> = useMemo(
    () => new Set((runDetail?.proposals ?? []).filter(p => p.source === 'ai').map(p => p.id)), [runDetail?.proposals]);
  const aiIdsRef = useRef(aiProposalIds);
  const removedRef = useRef(form.removed);
  const [state, setState] = useState({session, saving: false, pending: null as PendingDecision | null, conflicted: false, error: null as string | null, stack: [] as LocalDecision[], redo: [] as LocalDecision[]});
  const [confirmed, setConfirmed] = useState<{session: typeof session; rows: ReviewerDecisionResponse[]}>({session, rows: []});
  const confirmedRef = useRef(confirmed);
  useEffect(() => {
    valuesRef.current = values;
    knownRef.current.set(session, form.known);
    reviewerRef.current = currentUserId;
    decisionsRef.current = decisions;
    aiIdsRef.current = aiProposalIds;
    removedRef.current = form.removed;
    if (scopeRef.current !== session) {
      scopeRef.current = session;
      stackRef.current = [];
      redoRef.current = [];
      lockRef.current = false;
    }
  }, [session, values, currentUserId, decisions, aiProposalIds, form.known, form.removed]);

  const isCurrent = () => scopeRef.current === session;
  const sessionRows = (c: typeof confirmed) => (c.session === session ? c.rows : NO_DECISIONS);
  const historyFor = (rows: readonly ReviewerDecisionResponse[], coordinate: Coord) =>
    reviewerCoordinateHistory(rows, currentUserId, runId ?? '', coordinate.instanceId, coordinate.fieldId);
  // Grouped once per render: the link loop below looks up every form coordinate.
  const histories = reviewerHistoriesByCoord(mergeConfirmedRows(decisions, sessionRows(confirmed)), currentUserId, runId ?? '');
  const currentHistory = (instanceId: string, fieldId: string) => histories.get(coordKey(instanceId, fieldId)) ?? NO_DECISIONS;
  const acceptedProposalIdFor = (instanceId: string, fieldId: string) =>
    acceptedProposal(currentHistory(instanceId, fieldId), values[coordKey(instanceId, fieldId)]);

  const isAccepted = (proposal: RunValueProposal) => {
    const history = currentHistory(proposal.instanceId, proposal.fieldId);
    return acceptedProposal(history, values[coordKey(proposal.instanceId, proposal.fieldId)]) === proposal.id &&
      decisionMatchesVersion(history.at(-1)?.value, proposal.value);
  };

  // The AI link of each coordinate: the caller's latest decision on it, while
  // that decision still matches the value.
  const linkByKey: Record<string, string> = {};
  for (const key of Object.keys(values)) {
    const {instanceId, fieldId} = parseCoordKey(key);
    const link = acceptedProposalIdFor(instanceId, fieldId);
    if (link) linkByKey[key] = link;
  }

  /** The confirmed rows as of now (the ref is written with every confirmation), so async writes never read a stale render. */
  const setRows = (rows: ReviewerDecisionResponse[]) => {
    confirmedRef.current = {session, rows};
    setConfirmed(confirmedRef.current);
  };
  const latestHistory = (coordinate: Coord, run = runId ?? '') => {
    const rows = mergeConfirmedRows(decisionsRef.current, sessionRows(confirmedRef.current));
    return reviewerCoordinateHistory(rows, currentUserId, run, coordinate.instanceId, coordinate.fieldId);
  };
  /** This tab stored an answer: what is typed from now on starts from it. */
  const hold = (coordinate: Coord, decision: ReviewerDecisionResponse, value: unknown, link: string | null) => {
    const key = coordKey(coordinate.instanceId, coordinate.fieldId);
    const entry: Known = {value, link, head: decision.id, startedFrom: decision.id};
    knownRef.current.set(session, {...knownRef.current.get(session), [key]: entry});
    setForm(prev => (prev.scope === scope ? {...prev, known: {...prev.known, [key]: entry}} : prev));
  };
  // Confirmed rows are merged locally: a write never invalidates the run view.
  const record = (decision: ReviewerDecisionResponse, prior: Prior, undoable: boolean, redone = false) => {
    if (!isCurrent()) return;
    setRows([...sessionRows(confirmedRef.current), decision]);
    if (undoable) stackRef.current.push({instanceId: decision.instance_id, fieldId: decision.field_id, id: decision.id, expectedId: decision.id,
      predecessorId: prior.id, predecessor: prior.value, predecessorLink: prior.link, value: decision.value ?? {value: null}, proposalRecordId: decision.proposal_record_id ?? null});
    // A new action forks the history: what was undone before it can no longer be redone.
    if (undoable && !redone) redoRef.current = [];
    setState(prev => ({...prev, session, stack: [...stackRef.current], redo: [...redoRef.current]}));
  };

  const readHistory = async (coordinate: Coord): Promise<ReviewerDecisionResponse[] | Exclude<Outcome, 'saved'>> => {
    if (!runId || !currentUserId || !isCurrent()) return 'failed';
    const result = await fetchRunView(runId);
    if (!result.ok) return 'failed';
    if (!isCurrent() || result.data.run.id !== runId) return 'conflict';
    setRows(result.data.decisions);
    if (result.data.run.stage !== 'extract') return 'conflict';
    return historyFor(result.data.decisions, coordinate);
  };

  /** Stops every write of the session and says why; the re-read shows what is stored. */
  const freezeConflict = (why: string): SaveRefused => {
    blockedSessionsRef.current.set(session, why);
    if (isCurrent()) {
      setState(prev => ({...prev, session, conflicted: true, error: why}));
      if (runId) void queryClient.invalidateQueries({queryKey: runsKeys.detail(runId)});
    }
    return new SaveRefused(why);
  };

  /** A 409 DECISION_CONFLICT is a conflict; a 400 is one only when fresh authority shows the run left extract.
   * Both refresh the authoritative history; a known conflict also stops queued writes. */
  const settleFailure = async (error: unknown, coordinate: Coord): Promise<Exclude<Outcome, 'saved'>> => {
    if (!(error instanceof ApiError)) return 'failed';
    if (isEntryRemoved(error)) {
      notice.tellRefused(coordinate.instanceId);
      if (runId) void queryClient.invalidateQueries({queryKey: runsKeys.detail(runId)});
      return 'told';
    }
    if (isArticleRemoved(error)) {
      if (runId) void queryClient.invalidateQueries({queryKey: runsKeys.detail(runId)});
      return 'closed';
    }
    if (isConflict(error)) {
      freezeConflict(t('extraction', 'reviewDecisionConflict'));
      await readHistory(coordinate);
      return 'conflict';
    }
    if (error.status !== 400 || await readHistory(coordinate) !== 'conflict') return 'failed';
    freezeConflict(t('extraction', 'reviewDecisionTooLate'));
    return 'conflict';
  };

  /** The same for a step the person took (accept, undo, redo). Changed elsewhere, the newer answer
   * stays and is shown; no step on that question can be taken back any more. */
  const settleStep = async (error: unknown, coordinate: Coord): Promise<Exclude<Outcome, 'saved'>> => {
    if (!isConflict(error)) return settleFailure(error, coordinate);
    if (!isCurrent()) return 'told';
    const elsewhere = (entry: LocalDecision) => entry.instanceId !== coordinate.instanceId || entry.fieldId !== coordinate.fieldId;
    stackRef.current = stackRef.current.filter(elsewhere);
    redoRef.current = redoRef.current.filter(elsewhere);
    setState(prev => ({...prev, session, stack: [...stackRef.current], redo: [...redoRef.current]}));
    toast.error(t('extraction', 'reviewAnswerNewer'));
    return 'told';
  };

  const writeValue = async (params: WriteProposalParams): Promise<string | null> => {
    // A lifecycle flush belongs to its captured run, even after navigation.
    const blocked = blockedSessionsRef.current.get(session);
    if (blocked !== undefined || !currentUserId || reviewerRef.current !== currentUserId) return Promise.reject(new SaveRefused(blocked ?? t('extraction', 'reviewDecisionConflict')));
    const coordinate = {instanceId: params.instanceId, fieldId: params.fieldId};
    // A newer answer came in under this one: nobody here has seen it, so it is not overwritten.
    const key = coordKey(params.instanceId, params.fieldId);
    const known = knownRef.current.get(session)?.[key];
    const allUnsure = unsureRef.current.get(session) ?? new Map<string, unknown[]>();
    unsureRef.current.set(session, allUnsure);
    const unsure = allUnsure.get(key) ?? [];
    // Unless this page wrote it itself, and the reply got lost.
    const maybeOwn = (stored: unknown) => unsure.some(sent => decisionMatchesVersion(stored, sent));
    const foreign = overtaken(known) && !maybeOwn(known?.value);
    if (foreign) return Promise.reject(freezeConflict(t('extraction', 'reviewDecisionConflict')));
    const history = latestHistory(coordinate, params.runId);
    const head = history.at(-1);
    const link = !isValueEmpty(params.draft) && head?.proposal_record_id && aiIdsRef.current.has(head.proposal_record_id) ? head.proposal_record_id : null;
    const value = params.absentReason ? {value: params.normalizedValue, absent_reason: params.absentReason} : {value: params.normalizedValue};
    const send = (expected: string | null) => appendReviewerDecision(params.runId, {
      instance_id: params.instanceId, field_id: params.fieldId, decision: 'edit', proposal_record_id: link, value,
      expected_current_decision_id: expected,
    });
    let result = await send((overtaken(known) ? known?.head : known?.startedFrom) ?? null);
    if (!result.ok && isConflict(result.error) && unsure.length > 0) {
      const now = await readHistory(coordinate);
      const stored = Array.isArray(now) ? now.at(-1) : undefined;
      if (stored && maybeOwn(stored.value)) result = await send(stored.id);
    }
    if (!result.ok) {
      if (!isConflict(result.error)) allUnsure.set(key, [...unsure, value]);
      const outcome = await settleFailure(result.error, coordinate);
      return Promise.reject(outcome === 'conflict' ? new SaveRefused(blockedSessionsRef.current.get(session)!) : result.error);
    }
    allUnsure.delete(key);
    record(result.data, priorOf(history), true);
    const kept = acceptedProposal([result.data], params.draft);
    hold(coordinate, result.data, params.draft, kept);
    return kept;
  };

  // A conflict refuses every write until the caller goes on over the newer answer, and an article
  // that moved on takes none: trying again is no help.
  const canRetry = stage === 'extract' && !(state.session === session && state.conflicted);
  const autosave = useAutoSaveProposals({
    runId, stage, values, baseline: form.known, linkByKey, writeValue,
    scopeKey: session, enabled: enabled && !!currentUserId, debounceMs: args.debounceMs,
    retryFailed: canRetry,
  });
  // An answer on its way is waited for, one that could not be saved is asked about: every exit does.
  const onItsWay = enabled && !!currentUserId && stage === 'extract' && autosave.hasUnsavedChanges;
  useLeaveGuard(autosave.unsaved || onItsWay, () => false, {
    savesItself: canRetry && !autosave.unsaved,
    confirmed: autosave.discard,
    save: canRetry ? () => autosave.saveNow().then(() => 'saved' as const, () => 'failed' as const) : undefined,
  });

  const reconcile = (coordinate: Coord, decision: ReviewerDecisionResponse, draftAtStart: unknown) => {
    if (!isCurrent()) return;
    const key = coordKey(coordinate.instanceId, coordinate.fieldId);
    const value = currentValuesToValuesMap([{instance_id: coordinate.instanceId, field_id: coordinate.fieldId,
      value: decision.value, decision: 'edit'}])[key];
    // Preserve input made while the explicit request was in flight.
    const unchanged = sameValue(valuesRef.current[key], draftAtStart);
    autosave.acknowledge(key, value, decision.proposal_record_id);
    hold(coordinate, decision, value, decision.proposal_record_id);
    if (unchanged) updateValue(coordinate.instanceId, coordinate.fieldId, value);
  };

  const transact = (target: PendingDecision | null, operation: () => Promise<Outcome>): Promise<boolean> => {
    if (blockedSessionsRef.current.has(session) || lockRef.current || !runId || !currentUserId || !enabled || stage !== 'extract') return Promise.resolve(false);
    lockRef.current = true;
    setState(prev => ({...prev, session, saving: true, pending: target, error: null}));
    // What rejects is the flush of what was typed, which tells its own failure.
    return operation().catch((): Outcome => 'told').then(async outcome => {
      const ok = outcome === 'saved';
      if (!ok && isCurrent()) await queryClient.invalidateQueries({queryKey: runsKeys.detail(runId)});
      if (isCurrent()) {
        lockRef.current = false;
        const blocked = blockedSessionsRef.current.get(session);
        const error = blocked ?? (ok || outcome === 'told' ? null : t('extraction', outcome === 'closed' ? 'errors_articleRemoved' : 'reviewDecisionSaveFailed'));
        if (error !== null && outcome !== 'told') toast.error(error);
        setState(prev => ({...prev, session, saving: false, pending: null, error}));
      }
      return ok;
    });
  };

  /** Accept an AI proposal as the caller's decision — or, when it is the accepted one, reverse to the predecessor. */
  const acceptProposal = (proposal: RunValueProposal): Promise<boolean> => transact({instanceId: proposal.instanceId, fieldId: proposal.fieldId, proposalId: proposal.id}, async () => {
    if (valueAbsentReason(proposal.value) === 'no_information' && proposal.allowsNoInformation === false) return 'conflict';
    await autosave.saveNow(proposal);
    let outcome: Outcome = 'failed';
    await autosave.runExclusive(async () => {
      if (!isCurrent()) return;
      const history = latestHistory(proposal);
      const draft = valuesRef.current[coordKey(proposal.instanceId, proposal.fieldId)];
      const reverse = acceptedProposal(history, draft) === proposal.id &&
        decisionMatchesVersion(history.at(-1)?.value, proposal.value);
      const result = await appendReviewerDecision(runId!, {
        instance_id: proposal.instanceId, field_id: proposal.fieldId, decision: 'edit',
        ...(reverse ? reversalPayload(history) : {value: toConsensusValueEnvelope(proposal.value), proposal_record_id: proposal.id}),
        expected_current_decision_id: history.at(-1)?.id ?? null,
      });
      if (!result.ok) { outcome = await settleStep(result.error, proposal); return; }
      record(result.data, priorOf(history), true);
      reconcile(proposal, result.data, draft);
      outcome = 'saved';
    });
    return outcome;
  });

  /** Record published-before values as the caller's own answers, in one request. The server copies
   * each value and skips a coordinate the caller has answered meanwhile. */
  const keepPublished = (coordinates: Coord[]): Promise<boolean> => transact(null, async () => {
    await autosave.saveNow();
    let outcome: Outcome = 'failed';
    await autosave.runExclusive(async () => {
      if (!isCurrent()) return;
      const drafts = valuesRef.current;
      const priors = new Map(coordinates.map(c => [coordKey(c.instanceId, c.fieldId), priorOf(latestHistory(c))]));
      const result = await keepPublishedValues(runId!, {
        coordinates: coordinates.map(c => ({instance_id: c.instanceId, field_id: c.fieldId})),
      });
      if (!result.ok) { outcome = await settleFailure(result.error, coordinates[0]); return; }
      for (const decision of result.data.decisions) {
        const coordinate = {instanceId: decision.instance_id, fieldId: decision.field_id};
        const key = coordKey(coordinate.instanceId, coordinate.fieldId);
        record(decision, priors.get(key) ?? priorOf([]), true);
        reconcile(coordinate, decision, drafts[key]);
      }
      // One left out was answered in another tab: show that answer.
      if (result.data.decisions.length < coordinates.length) void queryClient.invalidateQueries({queryKey: runsKeys.detail(runId!)});
      outcome = 'saved';
    });
    return outcome;
  });

  /** Rejecting a proposal clears the coordinate; autosave writes the clear. */
  const rejectProposal = (instanceId: string, fieldId: string) => updateValue(instanceId, fieldId, null);

  /** Replays the top of `stack` as a guarded append: the head must still be the entry's expected decision. */
  const replayLocal = (stack: {current: LocalDecision[]}, payload: (entry: LocalDecision) => {value: Record<string, unknown>; proposal_record_id: string | null},
    onSaved: (entry: LocalDecision, decision: ReviewerDecisionResponse) => void): Promise<boolean> => {
    // What was done in a removed entry cannot be replayed.
    stack.current = stack.current.filter(entry => !removedRef.current.has(entry.instanceId));
    const top = stack.current.at(-1);
    return transact(top ? {instanceId: top.instanceId, fieldId: top.fieldId, proposalId: null} : null, async () => {
      // Flush all questions before choosing the latest CONFIRMED local write.
      await autosave.saveNow();
      let outcome: Outcome = 'failed';
      await autosave.runExclusive(async () => {
        const entry = stack.current.at(-1);
        if (!entry || !isCurrent()) return;
        const draft = valuesRef.current[coordKey(entry.instanceId, entry.fieldId)];
        // No pre-read: the server's expected-head guard is the check.
        const result = await appendReviewerDecision(runId!, {
          instance_id: entry.instanceId, field_id: entry.fieldId, decision: 'edit',
          ...payload(entry), expected_current_decision_id: entry.expectedId,
        });
        if (!result.ok) { outcome = await settleStep(result.error, entry); return; }
        if (!isCurrent()) return;
        stack.current.pop();
        onSaved(entry, result.data);
        reconcile(entry, result.data, draft);
        outcome = 'saved';
      });
      return outcome;
    });
  };

  const undoLatestLocalDecision = (): Promise<boolean> => replayLocal(stackRef, entry => ({value: entry.predecessor, proposal_record_id: entry.predecessorLink}), (entry, decision) => {
    // The compensating edit becomes the expected head for the preceding
    // local action on this coordinate; it is not itself an undoable action.
    const previous = [...stackRef.current].reverse().find(item => item.instanceId === entry.instanceId && item.fieldId === entry.fieldId);
    if (previous && previous.expectedId === entry.predecessorId) previous.expectedId = decision.id;
    redoRef.current.push({...entry, expectedId: decision.id});
    record(decision, {id: null, value: entry.predecessor, link: entry.predecessorLink}, false);
  });

  /** Re-applies the latest undone action, link included, on top of its compensating edit. */
  const redoLatestLocalDecision = (): Promise<boolean> => replayLocal(redoRef, entry => ({value: entry.value, proposal_record_id: entry.proposalRecordId}),
    (entry, decision) => record(decision, {id: entry.expectedId, value: entry.predecessor, link: entry.predecessorLink}, true, true));

  /** Goes on with what the form shows after a conflict, over the answers stored now.
   * This does not rebase an undo entry onto an external decision. */
  const resumeDraftAfterConflict = async (): Promise<boolean> => {
    if (!blockedSessionsRef.current.has(session) || lockRef.current || !runId || !currentUserId || !enabled) return false;
    lockRef.current = true;
    setState(prev => ({...prev, session, saving: true}));
    const authority = await fetchRunView(runId);
    if (!isCurrent()) return false;
    lockRef.current = false;
    const open = authority.ok && authority.data.run.id === runId && authority.data.run.stage === 'extract';
    if (open) {
      setRows(authority.data.decisions);
      const now = readRun(authority.data, currentUserId);
      setForm(prev => (prev.scope === scope ? continueOver(prev, now) : prev));
      blockedSessionsRef.current.delete(session);
      setState(prev => ({...prev, session, saving: false, conflicted: false, error: null}));
      return true;
    }
    const why = t('extraction', authority.ok ? 'reviewDecisionTooLate' : 'reviewDecisionSaveFailed');
    if (authority.ok) blockedSessionsRef.current.set(session, why);
    setState(prev => ({...prev, session, saving: false, conflicted: true, error: why}));
    toast.error(why);
    return false;
  };

  /** Flush pending edits; rejects when the flush failed, or a conflict stopped the session, and says so. */
  const saveNow: typeof autosave.saveNow = target => {
    const blocked = blockedSessionsRef.current.get(session);
    if (blocked === undefined) return autosave.saveNow(target);
    toast.error(blocked);
    return Promise.reject(new SaveRefused(blocked));
  };

  const activeState = state.session === session ? state : {saving: false, pending: null, conflicted: false, error: null, stack: [], redo: []};
  const undoable = activeState.stack.filter(entry => !form.removed.has(entry.instanceId));
  const redoable = activeState.redo.filter(entry => !form.removed.has(entry.instanceId));
  const closed = useMemo(() => (enabled && stage === 'extract' ? null : storedForm(form)), [enabled, stage, form]);
  return {
    values: closed?.values ?? values,
    /** Typed and never stored, where the run takes no answer any more: shown beside `values`, as not saved. */
    refused: closed?.refused ?? EMPTY_VALUES,
    updateValue,
    publishedBefore,
    /** Published before, and with no answer on this person's form. */
    unkept,
    keepPublished,
    acceptProposal,
    rejectProposal,
    isAccepted,
    acceptedProposalIdFor,
    /** Saving that a conflict stopped is not saved either: the header offers to try again. */
    saveState: activeState.conflicted ? 'error' as const : autosave.saveState,
    failing: activeState.conflicted || autosave.failing,
    lastSavedAt: autosave.lastSavedAt,
    saveNow,
    undoLatestLocalDecision,
    redoLatestLocalDecision,
    resumeDraftAfterConflict,
    leaveEntries: notice.leaveEntries,
    pendingDecision: activeState.pending,
    canUndo: undoable.length > 0,
    undoTarget: undoable.at(-1) ?? null,
    canRedo: redoable.length > 0,
    redoTarget: redoable.at(-1) ?? null,
    conflicted: activeState.conflicted,
    saving: activeState.saving || autosave.saveState === 'saving',
    error: activeState.error ?? autosave.error,
  };
}

export type RunValues = ReturnType<typeof useRunValues>;
