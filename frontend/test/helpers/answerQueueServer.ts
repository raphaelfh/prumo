/**
 * The answer queue against a server that holds rows, takes time and can fail, under a fake clock.
 * What counts is what the server stored, and which record is open.
 */
import {afterEach, beforeEach, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {createAnswerQueue} from '@/lib/screening/answerQueue';
import type {AnswerQueue} from '@/lib/screening/answerQueueTypes';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ListedRecord} from '@/lib/screening/queueList';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningDecisionCreate,
} from '@/services/screeningService';

export type Decision = NonNullable<ScreeningAssignmentRead['my_decision']>;
type Failure = {error: ApiError; stored?: boolean};

export const offline = () => new ApiError('NETWORK_ERROR', 'x', 0);
export const refusal = (code: string, status = 409, details?: Record<string, unknown>) =>
  new ApiError(code, 'x', status, undefined, details);
export const tooMany = () => new ApiError('RATE_LIMIT_EXCEEDED', 'x', 429);

const inWords = ({decision, exclusion_reason: reason}: Partial<ScreeningDecisionCreate> | ScreeningArbitrationCreate) =>
  reason ? `${decision}, ${reason}` : decision;

/** One person decides unless `twoPeople`; `latency` is each request's time. */
function fakeServer() {
  const server = {
    latency: 300,
    twoPeople: false,
    /** Every decision and withdrawal stored, in order. */
    log: [] as string[],
    counted: new Map<string, Decision>(),
    order: [] as string[],
    byOthers: new Set<string>(),
    /** Records the AI decided alone: its decision stands while the person has no answer. */
    byAi: new Set<string>(),
    /** Records removed from the project. */
    gone: new Set<string>(),
    /** The person's own sorted list: when it was learned, and the records in it; null is the starting order. */
    sorted: null as {at: string; ids: string[]} | null,
    /** Whether each answer that was stored said that a sorted list brought its record, in order. */
    marks: [] as string[],
    settled: new Map<string, ScreeningArbitrationCreate>(),
    /** Records whose ruling a colleague made. */
    settledByColleague: new Set<string>(),
    /** The ruling that stands, by record. */
    rulingIds: new Map<string, string>(),
    canResolve: false,
    /** The exclusion reasons offered; null takes any. */
    reasons: null as string[] | null,
    failures: [] as Array<Failure | null>,
    /** How many reads of a record fail from now on. */
    failsChecks: 0,
    requests: [] as string[],
    running: 0,
    mostAtOnce: 0,
    reads: [] as number[],
    read(id: string): ScreeningAssignmentRead {
      const mine = server.counted.get(id) ?? null;
      const ruling = server.settled.get(id);
      const taken = server.byOthers.has(id);
      const isAis = server.byAi.has(id) && !mine;
      return {
        id,
        my_decision: mine,
        status: taken || ruling || mine || isAis ? 'decided' : 'awaiting_me',
        can_change: mine !== null && !server.twoPeople && !ruling,
        can_resolve: server.canResolve,
        ruling_id: server.rulingIds.get(id) ?? null,
        outcome: ruling
          ? {
              kind: 'arbitrated',
              decision: ruling.decision,
              exclusion_reason: ruling.exclusion_reason ?? null,
              reasons_differ: false,
              settled_by_me: !server.settledByColleague.has(id),
            }
          : isAis
            ? {kind: 'ai', decision: 'exclude', exclusion_reason: null, reasons_differ: false, settled_by_me: false}
            : null,
        article: {id: `article-${id}`, title: `Title ${id}`, authors: null, publication_year: null},
      } as unknown as ScreeningAssignmentRead;
    },
    async request<T>(name: string, effect: () => T, failing = true): Promise<T> {
      server.requests.push(name);
      server.running += 1;
      server.mostAtOnce = Math.max(server.mostAtOnce, server.running);
      const failure = failing ? server.failures.shift() : undefined;
      await new Promise((resolve) => setTimeout(resolve, server.latency));
      server.running -= 1;
      if (failure && !failure.stored) throw failure.error;
      const answer = effect();
      if (failure) throw failure.error;
      return answer;
    },
    store(id: string, body: ScreeningDecisionCreate) {
      const mine = server.counted.get(id);
      const note = body.rationale ?? null;
      const reason = body.exclusion_reason ?? null;
      const isSame = mine?.decision === body.decision && mine.exclusion_reason === reason && mine.rationale === note;
      // A record of Second look keeps the same answer as a new one, only where it names the one that stands.
      if (isSame && body.confirms_decision_id !== mine.id) return server.read(id);
      if (reason !== null && server.reasons?.includes(reason) === false) throw refusal('SCREENING_UNKNOWN_EXCLUSION_REASON');
      if (server.byOthers.has(id)) throw refusal('SCREENING_REVIEWER_CAP');
      if (mine && server.twoPeople) throw refusal('SCREENING_DECISION_FINAL');
      server.log.push(`${id}:${inWords(body)}`);
      server.marks.push(`${id}:${body.from_sorted_list ?? 'left out'}`);
      server.counted.set(id, {
        id: `d${server.log.length}`,
        decision: body.decision,
        exclusion_reason: reason,
        rationale: note,
        created_at: 'now',
      });
      server.order = [...server.order.filter((other) => other !== id), id];
      return server.read(id);
    },
    /** A colleague records what was agreed. */
    colleagueRules(id: string, decision: Decision['decision'], reason: string | null = null) {
      server.settled.set(id, {decision, exclusion_reason: reason, ruled_on_decision_ids: ['d1', 'd2']});
      server.settledByColleague.add(id);
      server.rulingIds.set(id, `theirs${server.rulingIds.size + 1}`);
    },
    rule(id: string, body: ScreeningArbitrationCreate) {
      const stands = server.rulingIds.get(id) ?? null;
      if (body.seen_ruling_id !== undefined && body.seen_ruling_id !== stands) throw refusal('SCREENING_STALE_DECISIONS');
      server.settled.set(id, body);
      server.settledByColleague.delete(id);
      server.log.push(`${id}:ruled ${inWords(body)}`);
      server.rulingIds.set(id, `mine${server.log.length}`);
      return server.read(id);
    },
    withdraw(decisionId: string) {
      const id = server.order.at(-1);
      if (id === undefined || server.counted.get(id)?.id !== decisionId) throw refusal('SCREENING_NOT_LAST_ANSWER');
      server.log.push(`${id}:undo`);
      server.counted.delete(id);
      server.order.pop();
      return {assignment: server.read(id), undoable: server.undoable()};
    },
    undoable() {
      const id = server.order.at(-1);
      return id === undefined ? null : {assignment_id: id, decision_id: server.counted.get(id)!.id, leaves_included: false};
    },
  };
  return server;
}

export const NAMES = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12'];

export let server: ReturnType<typeof fakeServer>;
export let queue: AnswerQueue;

/** The list as the server has it now. */
export const rows = (): ListedRecord[] =>
  NAMES.map((id, rank) => {
    const mine = !server.counted.has(id) && !server.byOthers.has(id) && !server.byAi.has(id);
    const at = server.sorted?.at ?? null;
    return {
      id,
      articleId: `article-${id}`,
      name: id.toUpperCase(),
      rank: server.sorted?.ids.indexOf(id) ?? rank,
      order: at,
      awaitsMe: mine,
      queued: mine,
    };
  });
export const list = (options: {started?: boolean; begun?: number} = {}) =>
  queue.list({
    records: rows().filter(({id}) => !server.gone.has(id)),
    order: server.sorted?.at ?? null,
    undoable: server.undoable(),
    started: options.started ?? true,
    begun: options.begun ?? queue.mark(),
  });

/** A sorted list with `first` before the others, read by the queue at once. */
export function sort(at: string, ...first: string[]) {
  server.sorted = {at, ids: [...first, ...NAMES.filter((id) => !first.includes(id))]};
  list();
}

export function start(options: {started?: boolean} = {}) {
  queue = createAnswerQueue({
    send: (id, body) => server.request(`send ${id}`, () => server.store(id, body)),
    check: (id) =>
      server.request(
        `check ${id}`,
        () => {
          if (server.failsChecks > 0) {
            server.failsChecks -= 1;
            throw offline();
          }
          return server.read(id);
        },
        false,
      ),
    undo: (decisionId) => server.request('undo', () => server.withdraw(decisionId)),
    rule: (id, body) =>
      server.request(`rule ${id}`, () => server.rule(id, body)),
    now: () => Date.now(),
    wrote: () => undefined,
    readList: () => server.reads.push(Date.now()),
    ended: () => undefined,
  });
  list(options);
}

export const open = () => queue.snapshot().open?.id ?? null;
export const press = (decision: Decision['decision'], extra: {note?: string; exclusionReason?: string} = {}) =>
  queue.answer(open() ?? 'none', {decision, ...extra});
export const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
export const ref = (id: string) => ({id, articleId: `article-${id}`, name: id.toUpperCase(), rank: NAMES.indexOf(id), order: null});

/** A new server and queue for each test of the file, with the list read. */
export function setUpAnswerServer() {
  beforeEach(() => {
    vi.useFakeTimers();
    server = fakeServer();
    start();
  });
  afterEach(() => {
    queue.close();
    clearAnswerQueues();
    vi.useRealTimers();
  });
}
