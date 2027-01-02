/**
 * Joins the answer queue (`lib/screening/answerQueue`) of a phase to the services and the query
 * cache. The screens on it write only through it. The queue outlives them, and so does this bridge:
 * it ends with the account. Each phase has its own queue, fed only by its own list; a record read
 * goes to both, and moves nothing in the one that does not list it.
 *
 * The cached reads are kept true by what the writes return. A read that began before a write knows
 * nothing of it, so the write is put on top of what that read brings.
 */
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';
import {useEffect, useState, useSyncExternalStore} from 'react';
import {toast} from 'sonner';

import {useAuth} from '@/contexts/AuthContext';
import {assignmentQueryOptions} from '@/hooks/screening/useScreeningAssignment';
import {screeningConfigQueryOptions} from '@/hooks/screening/useScreeningConfig';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {ErrorResult} from '@/lib/error-utils';
import {screeningKeys} from '@/lib/query-keys/screening';
import {saidAfterAnswer} from '@/lib/screening/aiOnly';
import {announce} from '@/lib/screening/announce';
import {createAnswerQueue} from '@/lib/screening/answerQueue';
import type {AnswerQueue, AnswerQueueState, RecordChange} from '@/lib/screening/answerQueueTypes';
import {answerQueueOf} from '@/lib/screening/answerQueues';
import {answerErrorMessage, LEFT_FULL_TEXT} from '@/lib/screening/errors';
import {aiChoice, hasFullTextStep} from '@/lib/screening/home';
import {placesByMatch, rankInQueue} from '@/lib/screening/listOrder';
import {noticeText} from '@/lib/screening/notices';
import {isDoorOf, recordStatus} from '@/lib/screening/recordMode';
import {inMyQueue} from '@/lib/screening/records';
import {recordName} from '@/lib/screening/recordMeta';
import type {
  ScreeningAiCheckRead,
  ScreeningAiDifferenceRead,
  ScreeningAiOrderRead,
  ScreeningAiProgressRead,
} from '@/services/screeningAiService';
import {
  fetchAssignment,
  submitArbitration,
  submitDecision,
  undoAnswer,
  type ScreeningAssignmentRead,
  type ScreeningConfigRead,
  type ScreeningPhase,
  type ScreeningRecordRow,
  type ScreeningRecordsRead,
} from '@/services/screeningService';

/** A record read less than this ago is not read again when it opens. */
const FRESH_MS = 30_000;
/**
 * While answers go on, what the AI put in To resolve is read again at most this often: the server serves it
 * 30 times a minute to one person, in all their windows together.
 */
const DIFFERENCES_EVERY_MS = 15_000;

async function unwrap<T>(call: Promise<ErrorResult<T>>): Promise<T> {
  const result = await call;
  if (!result.ok) throw result.error;
  return result.data;
}

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

/** At full text a write, or the read made for one, finds no record once that left the step: the server knows it at title/abstract only. */
const asLeft = (error: unknown) =>
  error instanceof ApiError && isGone(error) ? new ApiError(LEFT_FULL_TEXT, error.message, 404, error.traceId) : error;

/** The record says only that the decision is the AI's: its criterion comes with the list, once that is read again. */
function aiDecisionOf(row: ScreeningRecordRow, {outcome}: ScreeningAssignmentRead): ScreeningRecordRow['ai_decision'] {
  if (outcome?.kind !== 'ai') return null;
  return row.ai_decision ?? {decision: outcome.decision === 'exclude' ? 'exclude' : 'include', criterion: null};
}

/** The list row as `read` has the record. */
function rowOf(row: ScreeningRecordRow, read: ScreeningAssignmentRead): ScreeningRecordRow {
  const status = recordStatus(read);
  return {
    ...row,
    status,
    my_decision: read.my_decision?.decision ?? null,
    my_exclusion_reason: read.my_decision?.exclusion_reason ?? null,
    my_answered_at: read.my_decision?.created_at ?? null,
    outcome: read.outcome?.decision ?? null,
    outcome_exclusion_reason: read.outcome?.exclusion_reason ?? null,
    outcome_kind: read.outcome?.kind ?? null,
    ai_decision: aiDecisionOf(row, read),
    // Only of an included article; of one included just now the list says it once it is read again.
    form_answers: status === 'included' && row.form_answers,
    held_as_duplicate: status === 'to_screen' && row.held_as_duplicate,
    second_look: status === 'conflict' ? row.second_look : null,
  };
}

/** What the writes of a phase returned, by the mark of when they did. */
interface Written {
  phase: ScreeningPhase;
  reads: Map<string, {read: ScreeningAssignmentRead; at: number}>;
  undoable: {value: ScreeningRecordsRead['undoable']; at: number} | null;
}

/** `data` with every write that ended after its read began; the same object when there is none. */
function withWrites(data: ScreeningRecordsRead, {phase, reads, undoable}: Written, begun: number): ScreeningRecordsRead {
  const missed = (id: string) => {
    const written = reads.get(id);
    return written && written.at > begun ? written.read : null;
  };
  const undoes = data.phase === phase && undoable !== null && undoable.at > begun;
  if (!undoes && !data.rows.some((row) => missed(row.assignment_id))) return data;
  return {
    ...data,
    ...(undoes ? {undoable: undoable.value} : {}),
    rows: data.rows.map((row) => {
      const read = missed(row.assignment_id);
      return read ? rowOf(row, read) : row;
    }),
  };
}

const startsWith = (key: readonly unknown[], prefix: readonly unknown[]) => prefix.every((part, at) => key[at] === part);

/** An order that is not the person's own: by AI match, or as the random check drew it. */
interface GivenOrder {
  /** What it was made from. */
  read: ScreeningAiOrderRead | ScreeningAiCheckRead;
  by: 'match' | 'draw';
  places: ReadonlyMap<string, number>;
  name: string;
}

/** Every reply that holds something the AI found, but for the order. */
const aiSaid = (projectId: string): (readonly unknown[])[] => [
  screeningKeys.aiDifferences(projectId),
  screeningKeys.aiProgress(projectId),
  screeningKeys.aiResults(projectId, '', []).slice(0, 3),
  // Of every record, in any project.
  screeningKeys.aiFindings('', null).slice(0, 2),
];

/** The screens that show a queue: how many are mounted, and the way back to them. */
interface Visits {
  enter(openAddress: (to: string) => void): () => void;
}
const visits = new WeakMap<AnswerQueue, Visits>();

function connect(queryClient: QueryClient, projectId: string, phase: ScreeningPhase): AnswerQueue {
  const cache = queryClient.getQueryCache();
  const recordsKey = screeningKeys.records(projectId);
  const listKey = screeningKeys.records(projectId, phase);
  /** Of every record read, in any project. */
  const assignmentsKey = screeningKeys.assignment('').slice(0, -1);
  const differencesKey = screeningKeys.aiDifferences(projectId);
  const configKey = screeningKeys.config(projectId);
  const orderKey = screeningKeys.aiOrder(projectId);
  const progressKey = screeningKeys.aiProgress(projectId);
  const checkKey = screeningKeys.aiCheck(projectId, true);
  const written: Written = {phase, reads: new Map(), undoable: null};
  /** When the read of a query began, by its hash. */
  const begun = new Map<string, number>();
  const listHash = cache.build(queryClient, {queryKey: listKey}).queryHash;

  const reach = <T>(call: Promise<ErrorResult<T>>) =>
    unwrap(call).catch((error: unknown) => Promise.reject(phase === 'full_text' ? asLeft(error) : error));

  /** Refused because the protocol's reasons changed: every other record was read with the old ones. The queue reads `id` itself. */
  const readReasonsAgain = (id: string, error: unknown) => {
    if (!(error instanceof ApiError) || error.code !== 'SCREENING_UNKNOWN_EXCLUSION_REASON') return;
    void queryClient.invalidateQueries({
      queryKey: assignmentsKey,
      predicate: ({queryKey}) => queryKey.at(-1) !== id,
    });
  };
  const answered = (id: string, call: Promise<ErrorResult<ScreeningAssignmentRead>>) =>
    reach(call).catch((error: unknown) => {
      readReasonsAgain(id, error);
      throw error;
    });

  /** When it was last read because of an answer. */
  let differencesAt = -Infinity;
  let differencesDue: ReturnType<typeof setTimeout> | undefined;
  const readDifferences = () => {
    clearTimeout(differencesDue);
    differencesDue = undefined;
    differencesAt = Date.now();
    void queryClient.invalidateQueries({queryKey: differencesKey});
  };
  const readDifferencesSoon = () => {
    if (differencesDue !== undefined) return;
    const wait = differencesAt + DIFFERENCES_EVERY_MS - Date.now();
    if (wait <= 0) readDifferences();
    else differencesDue = setTimeout(readDifferences, wait);
  };

  const queue = createAnswerQueue({
    send: (id, body) => answered(id, submitDecision(id, body)),
    check: (id) => reach(fetchAssignment(id)),
    undo: (decisionId) => unwrap(undoAnswer(projectId, {phase, decision_id: decisionId})),
    rule: (id, body) => answered(id, submitArbitration(id, body)),
    now: () => Date.now(),
    wrote({read, undoable}: RecordChange) {
      const before = queue.mark();
      const at = queue.mark();
      written.reads.set(read.id, {read, at});
      if (undoable !== undefined) written.undoable = {value: undoable, at};
      queryClient.setQueryData(screeningKeys.assignment(read.id), read);
      queryClient.setQueriesData<ScreeningRecordsRead>(
        {queryKey: recordsKey},
        (data) => data && withWrites(data, written, before),
      );
      if (phase === 'title_abstract' && choice === 'check') {
        // Of an answer or a ruling, not of an undo.
        saysProgress ||= read.my_decision !== null || read.outcome !== null;
        void queryClient.invalidateQueries({queryKey: checkKey});
      }
      // Settled again, the record leaves what the AI put in To resolve. A read on its way does not know it yet.
      if (queryClient.getQueryData(differencesKey) === undefined) return;
      void queryClient.cancelQueries({queryKey: differencesKey});
      queryClient.setQueryData<ScreeningAiDifferenceRead[]>(differencesKey, (list) =>
        list?.filter((one) => one.assignment_id !== read.id || isDoorOf(one.settle, read)),
      );
    },
    readList(anew) {
      void queryClient.invalidateQueries(
        {
          queryKey: screeningKeys.project(projectId),
          predicate: ({queryKey}) => !startsWith(queryKey, differencesKey),
        },
        {cancelRefetch: anew},
      );
      readDifferencesSoon();
    },
    ended() {
      stop();
      clearTimeout(differencesDue);
      toast.dismiss(toastId);
    },
  });

  const readConfig = () => queryClient.getQueryData<ScreeningConfigRead>(configKey);
  let choice = aiChoice(readConfig());
  const isAiFirst = () => phase === 'title_abstract' && choice === 'first';
  const isChecking = () => phase === 'title_abstract' && choice === 'check';
  /** The order that is given, as last read; the name of a list by match grows with each new one. */
  let given: GivenOrder | null = null;
  let aiLists = 0;
  const readGiven = (): GivenOrder | null => {
    if (isChecking()) {
      const read = queryClient.getQueryData<ScreeningAiCheckRead>(checkKey);
      if (read === given?.read) return given;
      const name = `check-${read?.check_id}`;
      // Each read names only the next records of the draw: the ones it named before keep their place.
      const places = new Map(given?.name === name ? given.places : []);
      read?.next?.forEach((id) => places.has(id) || places.set(id, places.size));
      given = read ? {read, by: 'draw', places, name} : null;
      return given;
    }
    const read = isAiFirst() ? queryClient.getQueryData<ScreeningAiOrderRead>(orderKey) : undefined;
    if (read === given?.read) return given;
    aiLists += 1;
    given = read ? {read, by: 'match', places: placesByMatch(read), name: `ai-${aiLists}`} : null;
    return given;
  };

  /** An answer was stored, and how far the check is now was not said yet. */
  let saysProgress = false;
  /** The check of which it was said that enough are kept. */
  let toldReady: string | null = null;
  const readCheck = (check: ScreeningAiCheckRead | undefined) => {
    feedAgain();
    if (!check) return;
    if (check.state !== 'ready') toldReady = null;
    if (!saysProgress) return;
    saysProgress = false;
    if (toldReady !== null) return;
    if (check.state === 'ready') toldReady = check.check_id ?? '';
    announce(saidAfterAnswer(check, readConfig()?.can_manage === true));
  };

  let fedSince = 0;
  let fedOrder: GivenOrder | null = null;
  let fedChoice = choice;
  const feed = (data: ScreeningRecordsRead, since: number) => {
    fedSince = since;
    const other = readGiven();
    fedOrder = other;
    fedChoice = choice;
    // As drawn while a random check is open, by AI match under AI first, and in the starting order while
    // that is not read; else the person's own sorted list, at title and abstract only; else the starting order.
    const isOwn = !isAiFirst() && !isChecking();
    const order = other?.name ?? (isOwn ? data.my_order_at : null) ?? null;
    const by = other?.by;
    const queueOrder = {isOwn, places: other?.places ?? null};
    queue.list({
      records: data.rows.map((row) => ({
        id: row.assignment_id,
        articleId: row.article_id,
        name: recordName(row.first_author, row.publication_year, row.title),
        rank: rankInQueue(row, queueOrder),
        order,
        by,
        awaitsMe: row.status === 'to_screen',
        queued: inMyQueue(row),
      })),
      order,
      by,
      undoable: data.undoable ?? null,
      // No choice of who decides is stored before the first answer.
      started: data.reviewer_count !== null,
      begun: since,
    });
  };

  /** The same records, in the order that is true now. */
  const feedAgain = () => {
    if (readGiven() === fedOrder && choice === fedChoice) return;
    const data = queryClient.getQueryData<ScreeningRecordsRead>(listKey);
    if (data) feed(data, fedSince);
  };
  /** Whoever changed the choice: what went by the last one is gone. */
  const readChoice = () => {
    const now = aiChoice(readConfig());
    if (now === choice) return;
    choice = now;
    saysProgress = false;
    queryClient.removeQueries({queryKey: orderKey});
    // Nothing the AI said stays while a random check is open.
    if (now === 'check') aiSaid(projectId).forEach((queryKey) => queryClient.removeQueries({queryKey}));
    feedAgain();
  };
  let isAiReading = queryClient.getQueryData<ScreeningAiProgressRead>(progressKey)?.state === 'reading';
  /** The AI has read its last records: they have a place now. */
  const readProgress = (progress: ScreeningAiProgressRead | undefined) => {
    const wasReading = isAiReading;
    isAiReading = progress?.state === 'reading';
    if (!wasReading || isAiReading) return;
    void queryClient.invalidateQueries({queryKey: orderKey});
    // Whether a check can start may have waited for it.
    void queryClient.invalidateQueries({queryKey: screeningKeys.aiCheck(projectId)});
  };

  const stop = cache.subscribe((event) => {
    if (event.type !== 'updated') return;
    const {query, action} = event;
    const {queryHash, queryKey} = query;
    if (phase === 'title_abstract' && action.type === 'success') {
      if (startsWith(queryKey, configKey)) readChoice();
      else if (startsWith(queryKey, orderKey)) feedAgain();
      else if (startsWith(queryKey, checkKey)) readCheck(query.state.data as ScreeningAiCheckRead | undefined);
      else if (startsWith(queryKey, progressKey)) readProgress(query.state.data as ScreeningAiProgressRead | undefined);
    }
    if (action.type === 'fetch' && startsWith(queryKey, differencesKey)) {
      // Asked for by whatever screen: it knows every answer stored by now.
      clearTimeout(differencesDue);
      differencesDue = undefined;
    }
    const isRecords = startsWith(queryKey, recordsKey);
    if (!isRecords && !startsWith(queryKey, assignmentsKey)) return;
    if (action.type === 'fetch') begun.set(queryHash, queue.mark(queryHash === listHash));
    if (action.type === 'error') {
      if (queryHash === listHash) queue.unread();
      else if (!isRecords && isGone(action.error)) queue.lost(queryKey.at(-1) as string);
    }
    if (action.type !== 'success' || action.manual) return;

    const since = begun.get(queryHash) ?? 0;
    const updatedAt = query.state.dataUpdatedAt;
    if (isRecords) {
      const data = query.state.data as ScreeningRecordsRead;
      const known = withWrites(data, written, since);
      if (known !== data) queryClient.setQueryData(queryKey, known, {updatedAt});
      if (queryHash === listHash) feed(known, since);
      return;
    }
    const read = query.state.data as ScreeningAssignmentRead;
    if (read.project_id !== projectId) return;
    const later = written.reads.get(read.id);
    if (later && later.at > since) queryClient.setQueryData(queryKey, later.read, {updatedAt});
    else queue.seen(read);
  });

  const cached = queryClient.getQueryData<ScreeningRecordsRead>(listKey);
  if (cached) feed(cached, queue.mark());

  const toastId = `answer-not-saved-${projectId}-${phase}`;
  let mounted = 0;
  let openAddress: ((to: string) => void) | null = null;
  /** The failure the toast has told. */
  let told: unknown = null;
  /** No Screening screen is there to say that an answer was not saved. */
  const tell = () => {
    const {failed} = queue.snapshot();
    if (mounted > 0 || !failed || failed.error === told) return;
    told = failed.error;
    const {record, kind, error} = failed;
    const place = kind === 'answer' ? 'read=1' : `article=${record.articleId}`;
    toast.error(t('screening', 'errAnswerNotSaved').replace('{{record}}', () => record.name), {
      id: toastId,
      description: answerErrorMessage(error),
      duration: Infinity,
      action: {
        label: t('screening', 'errAnswerOpen'),
        onClick: (event) => {
          // The page there may ask first: the message goes once Screening is open.
          event.preventDefault();
          openAddress?.(`/projects/${projectId}?tab=screening&screeningTab=${phase}&${place}`);
        },
      },
    });
  };
  queue.subscribe(tell);
  visits.set(queue, {
    enter(open) {
      mounted += 1;
      openAddress = open;
      told = null;
      toast.dismiss(toastId);
      return () => {
        mounted -= 1;
        // After the next screen of Screening, if there is one, has mounted.
        queueMicrotask(() => {
          if (mounted > 0) return;
          queue.leave();
          // To resolve, if that is where they went, says what is true now.
          if (differencesDue !== undefined) readDifferences();
          tell();
        });
      };
    },
  });
  return queue;
}

/**
 * The person's queue in this phase of the project, and its state. It reads the list of full text only
 * where the config, as the tab has read it, has that step: else the server refuses the list.
 */
export function useAnswerQueue(projectId: string, phase: ScreeningPhase): {queue: AnswerQueue; state: AnswerQueueState} {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const navigate = useGuardedNavigate();
  const queue = answerQueueOf(user?.id ?? '', projectId, phase, () => connect(queryClient, projectId, phase));
  const state = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const {data: config} = useQuery({...screeningConfigQueryOptions(projectId), enabled: false});
  const reads = phase === 'title_abstract' || (config !== undefined && hasFullTextStep(config));
  // The queue hears the list through the cache.
  useScreeningRecords(projectId, phase, reads);
  useEffect(() => visits.get(queue)?.enter((to) => navigate(to)), [queue, navigate]);
  // A list that is asked for no more is not out of date.
  return {queue, state: reads || !state.listStale ? state : {...state, listStale: false}};
}

/** What was refused since this screen opened, in words: it may be an answer given on another one. */
export function useNewRefusal({notice}: AnswerQueueState): string | null {
  const [arrived] = useState(notice);
  return notice !== arrived && notice?.kind === 'refused' ? noticeText(notice) : null;
}

/** The open record as read, with the next ones read ahead. */
export function useQueueRecord({open, ahead}: AnswerQueueState) {
  const queryClient = useQueryClient();
  useEffect(() => {
    ahead.forEach(({id}) => void queryClient.prefetchQuery({...assignmentQueryOptions(id), staleTime: FRESH_MS}));
  }, [ahead, queryClient]);
  return useQuery({...assignmentQueryOptions(open?.id ?? ''), enabled: open !== null, staleTime: FRESH_MS});
}
