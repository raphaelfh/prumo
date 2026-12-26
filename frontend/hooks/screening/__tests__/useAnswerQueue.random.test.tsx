/**
 * The answer queue and its bridge under random work: a person who answers, undoes, changes, leaves
 * and comes back, a colleague on the same records, and a network that is slow, loses requests and
 * responses, and asks to wait. The seeds are fixed, so a run is always the same one.
 *
 * Not in it, because the client cannot help it: a try given up as lost that still reaches the
 * server after another answer has replaced it.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({userId: 'u1'}));
const service = vi.hoisted(() => ({
  fetchScreeningRecords: vi.fn(),
  fetchAssignment: vi.fn(),
  submitDecision: vi.fn(),
  submitArbitration: vi.fn(),
  undoAnswer: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: auth.userId}})}));
vi.mock('@/services/screeningService', () => service);
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {error: vi.fn(), dismiss: vi.fn()})}));

import {assignmentFor, records, row} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {useAnswerQueue, useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {ApiError} from '@/integrations/api/client';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues, type AnswerQueue} from '@/lib/screening/answerQueue';
import type {ScreeningAssignmentRead, ScreeningDecisionCreate, ScreeningRecordsRead} from '@/services/screeningService';

const IDS = Array.from({length: 9}, (_, n) => `a${n + 1}`);
const ROWS = IDS.map((id, n) =>
  row({article_id: `art-${id}`, assignment_id: id, queue_rank: n + 1, title: `Title ${id}`, first_author: `${id}, X`}),
);
const LIST = screeningKeys.records('p1', 'title_abstract');

type Decision = ScreeningDecisionCreate['decision'];
type Mine = NonNullable<ScreeningAssignmentRead['my_decision']>;

/** mulberry32: the same numbers for the same seed. */
function randomOf(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (share: number) => next() < share,
    upTo: (most: number) => Math.floor(next() * most),
    of: <T,>(all: readonly T[]): T => all[Math.floor(next() * all.length)],
  };
}
type Random = ReturnType<typeof randomOf>;

/** The server's rules for one phase; two answers on a record stay held, so its author may still undo. */
function serverOf(random: Random, twoPeople: boolean, chosenAtStart: boolean) {
  const mine = new Map<string, Mine>();
  const theirs = new Set<string>();
  /** My answers that count, the newest last. */
  let order: string[] = [];
  const log: string[] = [];
  const state = {calm: false, writes: 0, mostWrites: 0, sent: [] as string[], limitedUntil: 0};

  const refuse = (code: string) => new ApiError(code, code, 409);
  const read = (id: string): ScreeningAssignmentRead => {
    const answer = mine.get(id) ?? null;
    const decided = !twoPeople && (answer !== null || theirs.has(id));
    return {
      ...assignmentFor(ROWS.find((candidate) => candidate.assignment_id === id)!),
      status: decided ? 'decided' : answer ? 'awaiting_others' : 'awaiting_me',
      my_decision: answer,
      can_change: !twoPeople && answer !== null,
      outcome: decided
        ? {kind: 'solo', decision: answer?.decision ?? 'exclude', exclusion_reason: null, reasons_differ: false, settled_by_me: false}
        : null,
    };
  };
  const undoable = () => {
    const id = order.at(-1);
    return id === undefined ? null : {assignment_id: id, decision_id: mine.get(id)!.id};
  };
  const STATUS = {include: 'included', exclude: 'excluded', maybe: 'maybe', not_retrieved: 'not_retrieved'} as const;
  const list = (): ScreeningRecordsRead => ({
    ...records(
      ROWS.map((source) => {
        const {status, my_decision: answer, outcome} = read(source.assignment_id!);
        return {
          ...source,
          status: outcome ? STATUS[outcome.decision] : status === 'awaiting_me' ? 'to_screen' : 'waiting',
          my_decision: answer?.decision ?? null,
          my_answered_at: answer?.created_at ?? null,
          outcome: outcome?.decision ?? null,
          outcome_kind: outcome?.kind ?? null,
          second_look: null,
        };
      }),
    ),
    // The first answer of a project stores who decides.
    reviewer_count: chosenAtStart || log.length > 0 || theirs.size > 0 ? (twoPeople ? 2 : 1) : null,
    undoable: undoable(),
  });
  const decide = (id: string, body: ScreeningDecisionCreate) => {
    const before = mine.get(id);
    if (before?.decision === body.decision) return read(id);
    if (before && twoPeople) throw refuse('SCREENING_DECISION_FINAL');
    if (!before && !twoPeople && theirs.has(id)) throw refuse('SCREENING_REVIEWER_CAP');
    log.push(`${id}:${body.decision}`);
    mine.set(id, {
      id: `d${log.length}`,
      decision: body.decision,
      exclusion_reason: null,
      rationale: null,
      created_at: `t${log.length}`,
    } as Mine);
    order = [...order.filter((other) => other !== id), id];
    return read(id);
  };
  const undo = (decisionId: string) => {
    const last = undoable();
    if (last?.decision_id !== decisionId) throw refuse('SCREENING_NOT_LAST_ANSWER');
    log.push(`${last.assignment_id}:undo`);
    mine.delete(last.assignment_id);
    order.pop();
    return {assignment: read(last.assignment_id), undoable: undoable()};
  };

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** One request: it takes time each way, and may be lost on either. */
  async function request<T>(effect: () => T, write = false) {
    const slow = !state.calm && random.chance(0.15);
    const [there, back] = [random.upTo(slow ? 6000 : 400), random.upTo(slow ? 6000 : 400)];
    const trouble = state.calm ? 1 : random.upTo(100) / 100;
    if (write) state.mostWrites = Math.max(state.mostWrites, ++state.writes);
    try {
      await wait(there);
      if (trouble < 0.08) throw new ApiError('NETWORK_ERROR', 'lost on its way', 0);
      if (!state.calm && trouble >= 0.08 && trouble < 0.12) state.limitedUntil = Date.now() + random.upTo(80_000);
      if (!state.calm && Date.now() < state.limitedUntil) throw new ApiError('RATE_LIMIT_EXCEEDED', 'wait', 429);
      if (trouble >= 0.22 && trouble < 0.25) throw new ApiError('FORBIDDEN', 'refused', 403);
      const data = effect();
      await wait(back);
      if (trouble >= 0.12 && trouble < 0.22) throw new ApiError('TIMEOUT', 'response lost', 408);
      return {ok: true, data};
    } catch (error) {
      return {ok: false, error};
    } finally {
      if (write) state.writes -= 1;
    }
  }

  service.fetchScreeningRecords.mockImplementation(() => request(list));
  service.fetchAssignment.mockImplementation((id: string) => request(() => read(id)));
  service.submitDecision.mockImplementation((id: string, body: ScreeningDecisionCreate) => {
    state.sent.push(`${auth.userId} ${id}`);
    return request(() => decide(id, body), true);
  });
  service.undoAnswer.mockImplementation((_project: string, body: {decision_id: string}) => {
    state.sent.push(`${auth.userId} undo`);
    return request(() => undo(body.decision_id), true);
  });
  return {state, log, mine, theirs, undoable, list};
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** One run: random work for a while, then the network is good and the person ends what is open. */
async function run(seed: number, {accountChange = false} = {}) {
  const random = randomOf(seed);
  const twoPeople = random.chance(0.5);
  const server = serverOf(random, twoPeople, twoPeople || random.chance(0.6));
  const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  let queue!: AnswerQueue;
  const mount = () => {
    const view = renderHook(
      () => {
        const held = useAnswerQueue('p1');
        useQueueRecord(held.state);
        return held;
      },
      {wrapper},
    );
    queue = view.result.current.queue;
    return view;
  };
  let view: ReturnType<typeof mount> | null = mount();

  /** What the person last chose, and every choice in the order it was made. */
  const chosen = new Map<string, Decision | null>();
  const choices: string[] = [];
  /** Said as refused, or an undo whose response was lost: what the server has is what stands. */
  const open = new Set<string>();
  const story: string[] = [];
  const problem = (what: string) =>
    `seed ${seed}: ${what}\n${story.join('\n')}\nserver: ${server.log.join(' ')}\nqueue: ${JSON.stringify(queue.snapshot())}`;

  const choose = (id: string, decision: Decision, replaces: boolean) => {
    chosen.set(id, decision);
    // An answer in the place of one that was not saved goes before the one that waited behind it.
    const last = choices.reduce((found, choice, at) => (choice.startsWith(`${id}:`) ? at : found), -1);
    choices.splice(replaces ? last + 1 : choices.length, 0, `${id}:${decision}`);
    open.delete(id);
  };
  /** An answer dropped although nobody else had answered the record. */
  const dropped: string[] = [];
  /** After an undo without a response, only the next list read tells what Undo takes back. */
  let untold = false;
  const watch = queue.subscribe(() => {
    const {notice, undoable} = queue.snapshot();
    if (undoable !== null) untold = false;
    else if (notice?.kind === 'undone') untold = true;
    if (notice?.kind !== 'refused') return;
    const {id} = notice.record;
    const {code} = notice.error as ApiError;
    const byColleague = code === 'SCREENING_REVIEWER_CAP' && server.theirs.has(id);
    // An undo: its response was lost, or the one before it had arrived after all.
    const ofUndo = !code.startsWith('SCREENING_') || code === 'SCREENING_NOT_LAST_ANSWER';
    if (!byColleague && !ofUndo) dropped.push(`${id} ${code}`);
    open.add(id);
  });
  const press = () => {
    const {open: record, failed} = queue.snapshot();
    if (!record) return;
    const decision = random.of(['include', 'exclude', 'maybe'] as const);
    let taken = false;
    act(() => {
      taken = queue.answer(record.id, {decision});
    });
    if (taken) choose(record.id, decision, failed !== null);
    story.push(`${Date.now()} press ${record.id}:${decision} ${taken}`);
  };
  const check = () => {
    const now = queue.snapshot();
    const id = now.open?.id;
    if (id && !now.unsaved && !now.saving && !open.has(id)) {
      expect(chosen.get(id) ?? null, problem(`${id} is open and already answered`)).toBeNull();
    }
    const quiet = !now.unsaved && !now.saving && open.size === 0 && now.loaded && !untold;
    if (quiet) expect(now.undoable, problem('Undo is not for the last answer')).toEqual(server.undoable());
  };
  const undo = () => {
    void act(() => {
      const before = queue.snapshot();
      if (before.saving && !before.unsaved) return;
      void queue.undo().then((done) => {
        const {notice} = queue.snapshot();
        story.push(`${Date.now()} undone ${done}`);
        if (done && notice?.kind === 'undone') chosen.set(notice.record.id, null);
      });
    });
    story.push(`${Date.now()} undo`);
  };
  const change = () => {
    const id = random.of(IDS);
    const {failed, saving} = queue.snapshot();
    const known = client.getQueryData<ScreeningAssignmentRead>(screeningKeys.assignment(id));
    if (failed || saving || !known?.can_change || chosen.get(id) == null) return;
    const before = chosen.get(id)!;
    // Keep writes nothing.
    const decision = random.of((['include', 'exclude', 'maybe'] as const).filter((other) => other !== before));
    act(() => {
      choose(id, decision, false);
      const place = IDS.indexOf(id);
      void queue
        .change({id, articleId: `art-${id}`, name: id, rank: place + 1}, {decision})
        .then((stored) => {
          // Not stored and not kept as failed: it was given up behind another failure, and the caller told.
          if (!stored && queue.snapshot().failed?.record.id !== id && !open.has(id)) chosen.set(id, before);
          story.push(`${Date.now()} changed ${stored}`);
        });
    });
    story.push(`${Date.now()} change ${id}:${decision}`);
  };

  await pass(random.upTo(1500));
  const steps = 15 + random.upTo(25);
  for (let step = 0; step < steps; step += 1) {
    const what = random.upTo(100);
    if (what < 77) {
      if (!view) continue;
      if (what < 45) press();
      else if (what < 55) undo();
      else if (what < 62) act(() => void queue.retry());
      else if (what < 67) act(() => queue.step(random.of([1, -1])));
      else if (what < 72) act(() => queue.hold(random.chance(0.5)));
      else change();
    } else if (what < 85) {
      story.push(`${Date.now()} ${view ? 'leaves' : 'comes back'}`);
      view?.unmount();
      view = view ? null : mount();
    } else if (what < 93) {
      const id = random.of(IDS);
      if (server.mine.has(id) && !twoPeople) continue;
      server.theirs.add(id);
      story.push(`${Date.now()} colleague ${id}`);
    } else {
      story.push(`${Date.now()} another write reads the lists again`);
      act(() => void client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
    }
    await pass(random.chance(0.7) ? random.upTo(700) : random.upTo(9000));
    check();
  }

  if (accountChange) {
    press();
    const sent = server.state.sent.length;
    auth.userId = 'u2';
    act(() => {
      client.clear();
      clearAnswerQueues();
    });
    view?.unmount();
    await pass(200_000);
    expect(server.state.sent.slice(sent), problem('sent for another account')).toEqual([]);
    expect(queue.snapshot(), problem('shown to another account')).toMatchObject({
      open: null, failed: null, undoable: null, notice: null, unsaved: false,
    });
    watch();
    return;
  }

  server.state.calm = true;
  if (!view) mount();
  act(() => queue.hold(false));
  await pass(90_000);
  for (let tries = 0; queue.snapshot().failed && tries < 5; tries += 1) {
    act(() => void queue.retry());
    await pass(90_000);
  }
  expect(queue.snapshot(), problem('not at rest')).toMatchObject({unsaved: false, saving: false, failed: null});
  check();
  for (const id of IDS) {
    if (open.has(id)) continue;
    expect(server.mine.get(id)?.decision ?? null, problem(`${id} is not what was chosen last`)).toBe(chosen.get(id) ?? null);
  }
  expect(dropped, problem('an answer was dropped')).toEqual([]);
  // In order, and nothing that was never chosen.
  let at = 0;
  for (const entry of server.log.filter((line) => !line.endsWith(':undo'))) {
    at = choices.indexOf(entry, at) + 1;
    expect(at, problem(`${entry} was not chosen, or is out of order`)).toBeGreaterThan(0);
  }
  expect(server.state.mostWrites, problem('two writes at once')).toBeLessThanOrEqual(1);
  // The colleague's answers reach the list with its next read; mine are there at once.
  const mineIn = ({rows}: ScreeningRecordsRead) => rows.filter((r) => !open.has(r.assignment_id!)).map((r) => [r.assignment_id, r.my_decision]);
  const listed = client.getQueryData<ScreeningRecordsRead>(LIST);
  if (listed) expect(mineIn(listed), problem('the list')).toEqual(mineIn(server.list()));
  watch();
}

beforeEach(() => {
  vi.useFakeTimers();
  auth.userId = 'u1';
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
  vi.useRealTimers();
});

const seeds = (from: number, count: number) => Array.from({length: count}, (_, n) => from + n);

describe('random work', () => {
  it.each(seeds(1, 120))('seed %i: the server holds what the person last chose', (seed) => run(seed));
  it.each(seeds(100_001, 30))('seed %i: nothing is sent for another account', (seed) => run(seed, {accountChange: true}));
});
