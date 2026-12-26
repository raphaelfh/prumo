/**
 * The answer queue against a server that holds rows, takes time and can fail, under a fake clock.
 * What counts is what the server stored, and which record is open.
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {answerErrorMessage} from '@/lib/screening/errors';
import {
  answerQueueOf,
  anyUnsavedAnswer,
  clearAnswerQueues,
  createAnswerQueue,
  recordName,
  watchRefusals,
  watchUnsavedAnswers,
  type AnswerQueue,
  type ListedRecord,
} from '@/lib/screening/answerQueue';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningDecisionCreate,
} from '@/services/screeningService';

type Decision = NonNullable<ScreeningAssignmentRead['my_decision']>;
type Failure = {error: ApiError; stored?: boolean};

const offline = () => new ApiError('NETWORK_ERROR', 'x', 0);
const refusal = (code: string, status = 409, details?: Record<string, unknown>) =>
  new ApiError(code, 'x', status, undefined, details);
const tooMany = () => new ApiError('RATE_LIMIT_EXCEEDED', 'x', 429);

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
    settled: new Map<string, ScreeningArbitrationCreate>(),
    /** Records whose ruling a colleague made. */
    settledByColleague: new Set<string>(),
    /** The ruling that stands, by record. */
    rulingIds: new Map<string, string>(),
    canResolve: false,
    suggestion: null as string | null,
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
      return {
        id,
        my_decision: mine,
        status: taken || ruling || mine ? 'decided' : 'awaiting_me',
        can_change: mine !== null && !server.twoPeople && !ruling,
        can_resolve: server.canResolve,
        ruling_id: server.rulingIds.get(id) ?? null,
        outcome: ruling
          ? {
              kind: 'arbitrated',
              decision: ruling.decision,
              exclusion_reason: null,
              reasons_differ: false,
              settled_by_me: !server.settledByColleague.has(id),
            }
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
      if (mine && mine.decision === body.decision && mine.rationale === note) return server.read(id);
      if (server.byOthers.has(id)) throw refusal('SCREENING_REVIEWER_CAP');
      if (mine && server.twoPeople) throw refusal('SCREENING_DECISION_FINAL');
      if (body.ai_suggestion_id && body.ai_suggestion_id !== server.suggestion) throw refusal('SCREENING_AI_SUGGESTION_STALE');
      server.log.push(`${id}:${body.decision}`);
      server.counted.set(id, {
        id: `d${server.log.length}`,
        decision: body.decision,
        exclusion_reason: null,
        rationale: note,
        created_at: 'now',
      });
      server.order = [...server.order.filter((other) => other !== id), id];
      return server.read(id);
    },
    /** A colleague records what was agreed. */
    colleagueRules(id: string, decision: Decision['decision']) {
      server.settled.set(id, {decision, ruled_on_decision_ids: ['d1', 'd2']});
      server.settledByColleague.add(id);
      server.rulingIds.set(id, `theirs${server.rulingIds.size + 1}`);
    },
    rule(id: string, body: ScreeningArbitrationCreate) {
      const stands = server.rulingIds.get(id) ?? null;
      if (body.seen_ruling_id !== undefined && body.seen_ruling_id !== stands) throw refusal('SCREENING_STALE_DECISIONS');
      server.settled.set(id, body);
      server.settledByColleague.delete(id);
      server.log.push(`${id}:ruled ${body.decision}`);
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
      return id === undefined ? null : {assignment_id: id, decision_id: server.counted.get(id)!.id};
    },
  };
  return server;
}

const NAMES = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12'];

let server: ReturnType<typeof fakeServer>;
let queue: AnswerQueue;

/** The list as the server has it now. */
const rows = (): ListedRecord[] =>
  NAMES.map((id, rank) => {
    const mine = !server.counted.has(id) && !server.byOthers.has(id);
    return {id, articleId: `article-${id}`, name: id.toUpperCase(), rank, awaitsMe: mine, queued: mine};
  });
const list = (options: {started?: boolean; begun?: number} = {}) =>
  queue.list({
    records: rows(),
    undoable: server.undoable(),
    started: options.started ?? true,
    begun: options.begun ?? queue.mark(),
  });

function start(options: {started?: boolean} = {}) {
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

const open = () => queue.snapshot().open?.id ?? null;
const press = (decision: Decision['decision'], extra: {note?: string; aiSuggestionId?: string} = {}) =>
  queue.answer(open() ?? 'none', {decision, ...extra});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ref = (id: string) => ({id, articleId: `article-${id}`, name: id.toUpperCase(), rank: NAMES.indexOf(id)});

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

describe('saving in order', () => {
  it('ten answers, one every 400 ms, 300 ms per save: ten stored, in order, one at a time', async () => {
    for (let n = 0; n < 10; n += 1) {
      expect(press('exclude')).toBe(true);
      await pass(400);
    }
    expect(server.log).toEqual(NAMES.slice(0, 10).map((id) => `${id}:exclude`));
    expect(server.mostAtOnce).toBe(1);
    expect(queue.snapshot().unsaved).toBe(false);
  });

  it('with 2 s per save the third press is refused, says Saving and stays on its record', async () => {
    server.latency = 2000;
    press('exclude');
    await pass(400);
    press('maybe');
    await pass(400);
    expect(queue.snapshot().saving).toBe(true);
    expect(press('include')).toBe(false);
    expect(open()).toBe('r3');

    await pass(1200);
    expect(queue.snapshot().saving).toBe(false);
    expect(press('include')).toBe(true);
    await pass(6000);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe', 'r3:include']);
  });

  it('an answer for a record that is not the open one is not taken', async () => {
    press('exclude');
    expect(queue.answer('r1', {decision: 'include'})).toBe(false);
    expect(queue.answer('r3', {decision: 'include'})).toBe(false);
    await pass(1000);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it('a note is sent trimmed, and a blank one as none', async () => {
    press('exclude', {note: '  '});
    await pass(300);
    press('exclude', {note: ' why '});
    await pass(300);
    expect([server.counted.get('r1')!.rationale, server.counted.get('r2')!.rationale]).toEqual([null, 'why']);
  });

  it('J and K move without answering', async () => {
    queue.step(1);
    queue.step(1);
    expect(open()).toBe('r3');
    queue.step(-1);
    expect(open()).toBe('r2');
    press('include');
    expect(open()).toBe('r3');
    await pass(300);
    expect(server.log).toEqual(['r2:include']);
  });
});

describe('a save that fails', () => {
  it('brings its record back, and the next answer is not sent until Retry works', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    press('include');
    const {turn} = queue.snapshot();
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, failed: {record: {id: 'r1'}, decision: 'exclude', retry: true}});
    expect(queue.snapshot().turn).toBeGreaterThan(turn);
    await pass(10_000);
    expect(server.log).toEqual([]);

    const retried = queue.retry();
    expect(open()).toBe('r1');
    await pass(900);
    await expect(retried).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
    expect(open()).toBe('r3');
  });

  it('Retry after a lost response sends nothing twice', async () => {
    server.failures = [{error: offline(), stored: true}];
    press('exclude');
    await pass(300);
    void queue.retry();
    await pass(1000);
    expect(server.requests).toEqual(['send r1', 'check r1']);
    expect(server.log).toEqual(['r1:exclude']);
    expect(queue.snapshot()).toMatchObject({failed: null, open: {id: 'r2'}, undoable: {assignment_id: 'r1'}});
  });

  it('a Retry without a network fails again and keeps the answer', async () => {
    server.failures = [{error: offline()}, {error: offline()}];
    press('exclude');
    await pass(300);
    void queue.retry();
    await pass(600);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, decision: 'exclude'}, open: {id: 'r1'}});
    void queue.retry();
    await pass(600);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it.each([false, true])('Retry sends the note as it reads now, not as it was (two people: %s)', async (twoPeople) => {
    server.twoPeople = twoPeople;
    server.failures = [{error: offline(), stored: true}];
    queue.keepNote('r1', 'Small');
    press('exclude', {note: 'Small'});
    await pass(300);
    queue.keepNote('r1', 'Small sample');
    void queue.retry();
    await pass(900);
    expect(server.counted.get('r1')).toMatchObject({decision: 'exclude', rationale: 'Small sample'});
    expect(queue.snapshot()).toMatchObject({failed: null, notes: {}});
  });

  it('another answer replaces the unsaved one', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    await pass(300);
    expect(press('include')).toBe(true);
    await pass(600);
    expect(server.log).toEqual(['r1:include']);
    expect(open()).toBe('r2');
  });

  it('replaces also the one that did arrive, when two people decide and it cannot be answered again', async () => {
    server.twoPeople = true;
    server.failures = [{error: offline(), stored: true}];
    press('exclude');
    await pass(300);
    press('include');
    await pass(2000);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo', 'r1:include']);
    expect(server.counted.get('r1')!.decision).toBe('include');
  });

  it('never takes back an answer it did not send itself', async () => {
    server.twoPeople = true;
    server.failures = [{error: offline()}];
    press('exclude');
    await pass(300);
    server.store('r1', {decision: 'maybe'}); // another tab
    void queue.retry();
    await pass(2000);
    expect(server.log).toEqual(['r1:maybe']);
    expect(queue.snapshot()).toMatchObject({failed: null, notice: {kind: 'refused', record: {id: 'r1'}}});
  });

  it('while a note is typed the screen does not switch; the record comes back when the field is left', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    queue.hold(true);
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, failed: {record: {id: 'r1'}}});
    expect(press('include')).toBe(false);
    queue.hold(false);
    expect(open()).toBe('r1');
  });

  it('429 is sent again by itself, and is Not saved after 60 s', async () => {
    server.failures = [{error: tooMany()}, {error: tooMany()}];
    press('exclude');
    await pass(6000);
    expect(queue.snapshot()).toMatchObject({failed: null, unsaved: true});
    await pass(5000);
    expect(server.log).toEqual(['r1:exclude']);

    server.failures = Array.from({length: 40}, () => ({error: tooMany()}));
    press('include');
    await pass(58_000);
    expect(queue.snapshot().failed).toBeNull();
    await pass(10_000);
    expect(queue.snapshot().failed).toMatchObject({record: {id: 'r2'}, retry: true});
    const sent = server.requests.length;
    await pass(30_000);
    expect(server.requests).toHaveLength(sent);
  });

  it('a refusal nobody knows keeps the answer', async () => {
    server.failures = [{error: refusal('SOMETHING_NEW')}];
    press('exclude');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, decision: 'exclude'}, open: {id: 'r1'}});
  });

  it('a stale AI suggestion reads the record again, and the answer has to be given again', async () => {
    server.suggestion = 'new';
    press('exclude', {aiSuggestionId: 'old'});
    press('include');
    await pass(600);
    expect(server.requests).toEqual(['send r1', 'check r1']);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, retry: false}, open: {id: 'r1'}});
    await expect(queue.retry()).resolves.toBe(false);

    press('exclude', {aiSuggestionId: 'new'});
    await pass(900);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
  });
});

describe('what the reading screen shows meanwhile', () => {
  it('names the answer on its way, the one Undo would take back', async () => {
    expect(queue.snapshot().given).toBeNull();
    press('exclude');
    expect(queue.snapshot().given).toEqual({record: expect.objectContaining({id: 'r1'}), decision: 'exclude'});
    press('include');
    expect(queue.snapshot().given).toMatchObject({record: {id: 'r2'}, decision: 'include'});
    await pass(700);
    expect(queue.snapshot().given).toBeNull();
  });

  it('keeps a note by record until its answer is stored', async () => {
    queue.keepNote('r1', ' Small sample ');
    queue.step(1);
    queue.keepNote('r2', 'about r2');
    queue.step(-1);
    const both = {r1: ' Small sample ', r2: 'about r2'};
    expect(queue.snapshot().notes).toEqual(both);

    server.failures = [{error: offline()}];
    press('exclude', {note: queue.snapshot().notes.r1});
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, notes: both});
    void queue.retry();
    await pass(700);
    expect(server.counted.get('r1')!.rationale).toBe('Small sample');
    expect(queue.snapshot().open?.id).toBe('r2');
    expect(queue.snapshot().notes).toEqual({r2: 'about r2'});
    void queue.undo();
    await pass(300);
    expect(queue.snapshot().open?.id).toBe('r1');
    expect(queue.snapshot().notes).toEqual({r2: 'about r2'});
  });

  it('says when the open record is about to give its place: its own save, or an undo', async () => {
    press('exclude');
    expect(queue.snapshot().leaving).toBe(false); // r2 stays
    await pass(400);
    void queue.undo();
    expect(queue.snapshot().leaving).toBe(true);
    await pass(300);
    expect(queue.snapshot().leaving).toBe(false);
    server.failures = [{error: offline()}];
    press('exclude');
    await pass(300);
    void queue.retry();
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, leaving: true});
  });

  it('a record that cannot be read any more is said once, and the next loads', async () => {
    queue.lost('r1');
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: {kind: 'gone', record: {id: 'r1'}}});
    expect(server.reads).toHaveLength(1);
    const {notice} = queue.snapshot();
    queue.lost('r3'); // read ahead: skipped without a word
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice});
    expect(queue.snapshot().ahead.map(({id}) => id)).toEqual(['r4', 'r5', 'r6']);
  });

  it('a record the list goes on offering is not asked for in circles', async () => {
    queue.lost('r1');
    list();
    queue.step(-1);
    queue.lost('r1');
    expect(server.reads).toHaveLength(1);
  });

  it('a list read that failed is known until one works', () => {
    expect(queue.snapshot().listStale).toBe(false);
    queue.unread();
    expect(queue.snapshot().listStale).toBe(true);
    press('exclude');
    expect(queue.snapshot().listStale).toBe(true);
    list();
    expect(queue.snapshot().listStale).toBe(false);
  });
});

describe('a stale suggestion whose record could not be read again', () => {
  it('says that failure, and Retry reads it', async () => {
    server.suggestion = 'new';
    server.failsChecks = 1;
    press('exclude', {aiSuggestionId: 'old'});
    await pass(600);
    expect(queue.snapshot().failed).toMatchObject({retry: true, error: {code: 'NETWORK_ERROR'}});
    void queue.retry();
    await pass(1200);
    expect(queue.snapshot().failed).toMatchObject({retry: false, error: {code: 'SCREENING_AI_SUGGESTION_STALE'}});
  });
});

describe('undo', () => {
  it('counts as unsaved until it has ended, also while the server asks to wait', async () => {
    press('exclude');
    await pass(400);
    expect(queue.snapshot().unsaved).toBe(false);
    server.failures = [{error: tooMany()}];
    void queue.undo();
    expect(queue.snapshot().unsaved).toBe(true);
    await pass(4000);
    expect(queue.snapshot().unsaved).toBe(true);
    await pass(2000);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo']);
    expect(queue.snapshot().unsaved).toBe(false);
  });

  it('U then I before the undo returns stores nothing on the next record', async () => {
    press('exclude');
    await pass(400);
    const undone = queue.undo();
    expect(open()).toBe('r2');
    expect(press('include')).toBe(false);
    await pass(300);
    await expect(undone).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo']);
    expect(open()).toBe('r1');
  });

  it('U during a save takes back that answer once it is stored', async () => {
    press('exclude');
    await pass(400);
    press('maybe');
    void queue.undo();
    expect(press('include')).toBe(false);
    await pass(600);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe', 'r2:undo']);
    expect(open()).toBe('r2');
  });

  it('U during a save that fails is dropped, and the failed record comes back', async () => {
    press('exclude');
    await pass(400);
    server.failures = [{error: offline()}];
    press('maybe');
    const undone = queue.undo();
    await pass(3000);
    await expect(undone).resolves.toBe(false);
    expect(server.log).toEqual(['r1:exclude']);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r2'}}, open: {id: 'r2'}, saving: false});
  });

  it('U for an answer that is refused does not take back an earlier one', async () => {
    press('exclude');
    await pass(400);
    server.byOthers.add('r2');
    press('maybe');
    const undone = queue.undo();
    await pass(3000);
    await expect(undone).resolves.toBe(false);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it('two undos in a row, and the queue goes on from where it was', async () => {
    press('exclude');
    await pass(400);
    press('exclude');
    await pass(400);
    queue.step(1); // r3 is left for later: the person is at r4
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r2');
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
    expect(server.log.slice(2)).toEqual(['r2:undo', 'r1:undo']);

    press('include');
    expect(open()).toBe('r2');
    press('include');
    expect(open()).toBe('r4');
    await pass(600);
    expect(server.log.slice(4)).toEqual(['r1:include', 'r2:include']);
  });

  it('an undone record is in the queue again', async () => {
    press('exclude');
    await pass(400);
    void queue.undo();
    await pass(300);
    queue.step(1);
    expect(open()).toBe('r2');
    queue.step(-1);
    expect(open()).toBe('r1');
  });

  it('opens the undone record when nothing was left', async () => {
    NAMES.slice(1).forEach((id) => server.byOthers.add(id));
    list();
    press('exclude');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: null, loaded: true});
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
  });

  it('a refused undo is said, and the list is read', async () => {
    press('exclude');
    await pass(400);
    server.store('r9', {decision: 'include'}); // another tab: r1 is not the last one any more
    void queue.undo();
    await pass(300);
    expect(queue.snapshot()).toMatchObject({notice: {kind: 'refused', record: {id: 'r1'}}, saving: false, open: {id: 'r2'}});
    expect(server.reads).toHaveLength(1);
  });

  it('an undo whose response was lost is not said as refused: its record opens', async () => {
    press('exclude');
    await pass(400);
    press('maybe');
    await pass(400);
    server.failures = [{error: offline(), stored: true}];
    const undone = queue.undo();
    await pass(600);
    await expect(undone).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe', 'r2:undo']);
    // What Undo takes back next comes with the list.
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: {kind: 'undone', record: {id: 'r2'}}, undoable: null});
    expect(server.reads).toHaveLength(1);
  });

  it('an undo that did not arrive is said, and the answer stays', async () => {
    press('exclude');
    await pass(400);
    server.failures = [{error: offline()}];
    const undone = queue.undo();
    await pass(600);
    await expect(undone).resolves.toBe(false);
    expect(queue.snapshot()).toMatchObject({
      open: {id: 'r2'},
      notice: {kind: 'refused', record: {id: 'r1'}},
      undoable: {assignment_id: 'r1'},
      saving: false,
    });
  });

  it('does nothing when there is nothing to take back', async () => {
    await expect(queue.undo()).resolves.toBe(false);
    expect(server.requests).toEqual([]);
  });
});

describe('what the server says about a record', () => {
  it('a full record is said once and the queue goes on', async () => {
    server.byOthers.add('r1');
    press('exclude');
    press('include');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({failed: null, notice: {kind: 'refused', record: {id: 'r1'}}, open: {id: 'r3'}});
    await pass(300);
    expect(server.log).toEqual(['r2:include']);
  });

  it('a refused record does not come back from a list that was read before', async () => {
    const begun = queue.mark();
    const old = rows();
    server.byOthers.add('r1');
    press('exclude');
    await pass(300);
    queue.list({records: old, undoable: null, started: true, begun});
    queue.step(-1);
    expect(open()).toBe('r2');
  });

  it('the first answer of a project waits for its save', async () => {
    start({started: false});
    press('exclude');
    expect(open()).toBe('r1');
    expect(queue.snapshot().saving).toBe(true);
    expect(press('include')).toBe(false);
    await pass(300);
    expect(open()).toBe('r2');
    expect(server.reads).toHaveLength(1); // the choice is stored now

    press('include');
    expect(open()).toBe('r3');
    await pass(300);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
  });

  it('409 confirm needed keeps the answer, and Retry stores it after the manager confirmed', async () => {
    start({started: false});
    server.failures = [{error: refusal('SCREENING_CONFIRM_NEEDED', 409, {affected: 12})}];
    press('exclude');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, decision: 'exclude', retry: true}, open: {id: 'r1'}});
    void queue.retry();
    await pass(600);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it('a colleague ten records ahead: their records are skipped without an answer', async () => {
    NAMES.slice(1, 11).forEach((id) => server.byOthers.add(id));
    for (let from = 1; from < 11; from += 3) {
      queue.snapshot().ahead.forEach(({id}) => queue.seen(server.read(id)));
    }
    press('exclude');
    expect(open()).toBe('r12');
    await pass(300);
    expect(server.log).toEqual(['r1:exclude']);
    expect(queue.snapshot().notice).toMatchObject({kind: 'saved'});
    expect(server.reads.length).toBeGreaterThan(0);
  });

  it('an open record that is gone is said once, and the next loads', () => {
    queue.seen(server.read('r1'));
    server.byOthers.add('r1');
    list();
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: {kind: 'gone', record: {id: 'r1'}}});
    const {notice} = queue.snapshot();
    list();
    expect(queue.snapshot().notice).toBe(notice);
  });

  it('one that never showed is skipped without a word', () => {
    server.byOthers.add('r1');
    queue.seen(server.read('r1'));
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: null});
  });

  it('a new list never replaces the open record', () => {
    queue.step(1);
    queue.step(1);
    list();
    expect(open()).toBe('r3');
  });
});

describe('reading the list again', () => {
  it('a refusal reads it at once', async () => {
    server.byOthers.add('r1');
    press('exclude');
    await pass(300);
    expect(server.reads).toEqual([Date.now()]);
  });

  it('steady answering reads it every 15 s', async () => {
    NAMES.push(...Array.from({length: 100}, (_, n) => `s${n}`));
    try {
      list();
      for (let n = 0; n < 80; n += 1) {
        press('exclude');
        await pass(400);
        // Each read lands, as the hook would let it.
        if (server.reads.length > 0 && server.reads.at(-1)! > Date.now() - 400) queue.mark(true);
      }
      expect(server.reads).toHaveLength(2);
      expect(server.reads[1] - server.reads[0]).toBeGreaterThanOrEqual(15_000);
      expect(server.reads[1] - server.reads[0]).toBeLessThan(16_000);
    } finally {
      NAMES.length = 12;
    }
  });

  it('reads it once when nothing was pending for 2 s, and on leaving', async () => {
    press('exclude');
    await pass(300 + 1900);
    expect(server.reads).toHaveLength(0);
    await pass(200);
    expect(server.reads).toHaveLength(1);
    queue.leave();
    expect(server.reads).toHaveLength(1); // nothing new to read

    press('exclude');
    await pass(400);
    queue.leave();
    expect(server.reads).toHaveLength(2);
    await pass(5000);
    expect(server.reads).toHaveLength(2);
  });
});

describe('a change and a ruling', () => {
  beforeEach(async () => {
    press('exclude');
    await pass(400);
  });

  it('a change runs alone and waits for its save', async () => {
    press('include');
    const changed = queue.change(ref('r1'), {decision: 'maybe'});
    expect(press('include')).toBe(false);
    await pass(600);
    await expect(changed).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include', 'r1:maybe']);
    expect(server.mostAtOnce).toBe(1);
    expect(open()).toBe('r3');
    expect(queue.snapshot().undoable).toMatchObject({assignment_id: 'r1'});
  });

  it('a change that fails is kept, holds the queue, and Retry stores it once', async () => {
    server.failures = [{error: offline(), stored: true}];
    const changed = queue.change(ref('r1'), {decision: 'maybe'});
    await pass(300);
    await expect(changed).resolves.toBe(false);
    expect(queue.snapshot()).toMatchObject({failed: {kind: 'change', record: {id: 'r1'}}, open: {id: 'r2'}, unsaved: true});
    expect(press('include')).toBe(false);
    await expect(queue.change(ref('r5'), {decision: 'include'})).resolves.toBe(false);
    const retried = queue.retry();
    await pass(300);
    await expect(retried).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r1:maybe']);
  });

  it('a ruling sends the ids it was made on, and a lost response is not sent twice', async () => {
    server.failures = [{error: offline(), stored: true}];
    void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2']});
    await pass(300);
    expect(server.settled.get('r1')).toEqual({decision: 'include', ruled_on_decision_ids: ['d1', 'd2']});
    void queue.retry();
    await pass(300);
    expect(server.log).toEqual(['r1:exclude', 'r1:ruled include']);
    expect(queue.snapshot()).toMatchObject({failed: null, undoable: null});
  });

  it('a Retry of a ruling a colleague made meanwhile is not taken as mine: it says so, and what became of the note', async () => {
    server.failures = [{error: offline()}, {error: offline()}];
    void queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2']});
    await pass(300);
    server.settled.set('r1', {decision: 'include', ruled_on_decision_ids: ['d1', 'd2']});
    server.settledByColleague.add('r1');
    const retried = queue.retry();
    await pass(300);
    await expect(retried).resolves.toBe(false);
    expect(server.requests.slice(1)).toEqual(['rule r1', 'check r1']);
    const {failed, unsaved, notice} = queue.snapshot();
    expect({failed, unsaved}).toEqual({failed: null, unsaved: false});
    expect(notice).toMatchObject({kind: 'refused', record: {id: 'r1'}});
    expect(answerErrorMessage(notice && 'error' in notice && notice.error)).toBe(
      'A colleague settled this record the same way. Your note was not stored.',
    );
  });

  describe('a colleague settles the record differently meanwhile', () => {
    const wording = () => {
      const {failed} = queue.snapshot();
      return failed && answerErrorMessage(failed.error);
    };
    beforeEach(() => {
      server.canResolve = true;
    });

    it.each(['the first try', 'Retry'])('%s does not override it: it says how, and the choice stays', async (sent) => {
      if (sent === 'Retry') server.failures = [{error: offline()}];
      queue.keepNote('r1', 'We talked');
      void queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2'], seen: null});
      server.colleagueRules('r1', 'exclude');
      await pass(600);
      if (sent === 'Retry') {
        void queue.retry();
        await pass(900);
      }
      expect(server.log).toEqual(['r1:exclude']);
      expect(queue.snapshot()).toMatchObject({
        failed: {kind: 'ruling', decision: 'include', retry: false},
        notes: {r1: 'We talked'},
        unsaved: true,
      });
      expect(wording()).toBe('A colleague settled this record as Exclude meanwhile.');

      // With their ruling in view, mine is given again.
      const again = queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2'], seen: 'theirs1'});
      await pass(600);
      await expect(again).resolves.toBe(true);
      expect(server.log).toEqual(['r1:exclude', 'r1:ruled include']);
    });

    it('…or the same way, before the first try arrives: it is theirs', async () => {
      void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: null});
      server.colleagueRules('r1', 'include');
      await pass(600);
      const {failed, notice} = queue.snapshot();
      expect(failed).toBeNull();
      expect(notice).toMatchObject({kind: 'refused'});
      expect(answerErrorMessage(notice && 'error' in notice && notice.error)).toBe(
        'A colleague settled this record the same way.',
      );
    });

    it('a ruling given again over one of theirs that was seen is not taken as theirs', async () => {
      server.colleagueRules('r1', 'include');
      server.failures = [{error: offline()}];
      void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: 'theirs1'});
      await pass(300);
      const retried = queue.retry();
      await pass(600);
      await expect(retried).resolves.toBe(true);
      expect(server.log).toEqual(['r1:exclude', 'r1:ruled include']);
    });

    it('another choice after a ruling of mine that did arrive replaces it', async () => {
      server.failures = [{error: offline(), stored: true}];
      void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: null});
      await pass(300);
      const other = queue.rule(ref('r1'), {decision: 'exclude', ruledOn: ['d1', 'd2'], seen: null});
      await pass(600);
      await expect(other).resolves.toBe(true);
      expect(server.log).toEqual(['r1:exclude', 'r1:ruled include', 'r1:ruled exclude']);
    });
  });

  it('Keep after a ruling that failed drops it: what stood still stands, whoever settled it', async () => {
    server.settled.set('r1', {decision: 'include', ruled_on_decision_ids: ['d1', 'd2']});
    server.settledByColleague.add('r1');
    server.failures = [{error: offline()}];
    void queue.rule(ref('r1'), {decision: 'exclude', ruledOn: ['d1', 'd2']});
    await pass(300);
    const kept = queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], keeps: true});
    await pass(300);
    await expect(kept).resolves.toBe(true);
    expect(server.requests.slice(1)).toEqual(['rule r1', 'check r1']);
    expect(queue.snapshot()).toMatchObject({failed: null, unsaved: false});
  });

  it('a record opened from a list takes an answer, also the one its queue is on', async () => {
    queue.seen(server.read('r2'));
    const answered = queue.change(ref('r2'), {decision: 'include'});
    await pass(300);
    await expect(answered).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
    // It went because it was answered, which is what is said.
    expect(queue.snapshot()).toMatchObject({open: {id: 'r3'}, notice: {kind: 'saved', record: {id: 'r2'}}});
  });

  it('…given on a suggestion that changed, it is given again', async () => {
    server.failures = [{error: refusal('SCREENING_AI_SUGGESTION_STALE')}];
    void queue.change(ref('r3'), {decision: 'include'});
    await pass(600);
    expect(queue.snapshot().failed).toMatchObject({kind: 'change', record: {id: 'r3'}, retry: false});
  });

  it('…on a record that takes no answer any more, says only that the record changed', async () => {
    server.failures = [{error: refusal('SCREENING_AI_SUGGESTION_STALE')}];
    void queue.change(ref('r3'), {decision: 'include'});
    server.byOthers.add('r3');
    await pass(600);
    const {failed, notice} = queue.snapshot();
    expect(failed).toBeNull();
    expect(notice).toMatchObject({kind: 'refused', record: {id: 'r3'}});
    expect(answerErrorMessage(notice && 'error' in notice && notice.error)).toBe(
      'This record changed, so it was read again.',
    );
  });

  it('…and takes the place of an answer of the queue that failed on it', async () => {
    server.failures = [{error: offline()}];
    press('include');
    await pass(300);
    const answered = queue.change(ref('r2'), {decision: 'maybe'});
    await pass(600);
    await expect(answered).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe']);
    expect(queue.snapshot()).toMatchObject({failed: null, open: {id: 'r3'}});
  });

  it('Keep after a change that never arrived leaves Undo on the last answer', async () => {
    press('include');
    await pass(400);
    expect(queue.snapshot().undoable).toMatchObject({assignment_id: 'r2'});
    server.failures = [{error: offline()}];
    void queue.change(ref('r1'), {decision: 'maybe'});
    await pass(300);
    const kept = queue.change(ref('r1'), {decision: 'exclude', keeps: true});
    await pass(300);
    await expect(kept).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
    expect(queue.snapshot().undoable).toEqual(server.undoable());
  });

  it('a ruling on its way is not named as what Undo takes back', async () => {
    void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2']});
    expect(queue.snapshot()).toMatchObject({saving: true, given: null});
    await pass(300);
  });

  it('a note written after a ruling without an answer is stored, also when that ruling did arrive', async () => {
    server.failures = [{error: offline(), stored: true}];
    queue.keepNote('r1', 'We talked');
    void queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2']});
    await pass(300);
    queue.keepNote('r1', 'We talked twice');
    void queue.retry();
    await pass(600);
    expect(server.settled.get('r1')).toMatchObject({decision: 'include', rationale: 'We talked twice'});
    expect(queue.snapshot()).toMatchObject({failed: null, notes: {}});
  });

  it('a ruling on answers that changed is dropped when the record takes none any more', async () => {
    server.failures = [{error: refusal('SCREENING_STALE_DECISIONS')}];
    const ruled = queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1']});
    await pass(600);
    await expect(ruled).resolves.toBe(false);
    expect(server.requests.slice(1)).toEqual(['rule r1', 'check r1']);
    expect(queue.snapshot()).toMatchObject({failed: null, notice: {kind: 'refused', record: {id: 'r1'}}});
  });
});

describe('one queue per person and project', () => {
  const make = () => queue;

  it('is the same one every time, and tells when an answer is unsaved', async () => {
    const heard = vi.fn();
    const stop = watchUnsavedAnswers(heard);
    expect(answerQueueOf('u1', 'p1', make)).toBe(answerQueueOf('u1', 'p1', () => createAnswerQueue(null as never)));
    expect(anyUnsavedAnswer()).toBe(false);
    press('exclude');
    expect(anyUnsavedAnswer()).toBe(true);
    expect(heard).toHaveBeenCalled();
    await pass(300);
    expect(anyUnsavedAnswer()).toBe(false);
    stop();
  });

  it('tells each refusal once, before the answers count as saved', async () => {
    answerQueueOf('u1', 'p1', make);
    const heard: Array<[string, boolean]> = [];
    const stop = watchRefusals(({record}) => heard.push([record.id, queue.snapshot().unsaved]));
    const order: string[] = [];
    const stopBoth = [watchRefusals(() => order.push('refused')), watchUnsavedAnswers(() => order.push('unsaved'))];
    server.byOthers.add('r1');
    press('exclude');
    press('include');
    order.length = 0;
    await pass(300);
    expect(order).toEqual(['refused', 'unsaved']);
    await pass(700);
    expect(heard).toEqual([['r1', true]]);
    [stop, ...stopBoth].forEach((end) => end());
  });

  it('another account sends nothing and sees nothing', async () => {
    answerQueueOf('u1', 'p1', make);
    press('exclude');
    press('include');
    const undone = queue.undo();
    clearAnswerQueues();
    expect(anyUnsavedAnswer()).toBe(false);
    await expect(undone).resolves.toBe(false);
    await pass(60_000);
    expect(server.requests).toEqual(['send r1']); // on its way before the change
    expect(queue.snapshot()).toMatchObject({open: null, failed: null, undoable: null, notice: null, ahead: []});
    expect(server.reads).toEqual([]);
  });

  it('sends nothing again after the account changed during the wait of a 429', async () => {
    answerQueueOf('u1', 'p1', make);
    server.failures = [{error: tooMany()}];
    press('exclude');
    await pass(1000);
    clearAnswerQueues();
    await pass(60_000);
    expect(server.requests).toEqual(['send r1']);
  });
});

describe('recordName', () => {
  it.each([
    ['Barros, Luiz', 2022, 'Barros 2022'],
    ['WHO Working Group', 2020, 'WHO Working Group 2020'],
    ['Barros, Luiz', null, 'Barros'],
    [null, 2022, 'A title'],
    ['  ', 2022, 'A title'],
  ])('%s, %s: %s', (author, year, name) => {
    expect(recordName(author, year, 'A title')).toBe(name);
  });
});
