/**
 * The answer queue and its bridge under random work: a person who answers, undoes, changes, leaves
 * and comes back, settles, keeps, and edits a note after a failure; a colleague on the same records,
 * who may answer differently and settle too; AI suggestions that are made again; a start that a
 * manager has to confirm; at full text, main reasons that the protocol changes; and a network that is slow, loses requests and responses, and asks to
 * wait; at title and abstract, a sorted list of the person's own that is learned, learned again and
 * turned off and on at any moment. The seeds are fixed, so a run is always the same one.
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

import {assignmentFor, ftConfig, records, row} from '@/components/screening/__tests__/screening.fixtures';
import {useAnswerQueue, useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {assignmentQueryOptions} from '@/hooks/screening/useScreeningAssignment';
import {ApiError} from '@/integrations/api/client';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {AnswerQueue} from '@/lib/screening/answerQueue';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningDecisionCreate,
  ScreeningPhase,
  ScreeningRecordsRead,
} from '@/services/screeningService';

const IDS = Array.from({length: 9}, (_, n) => `a${n + 1}`);
const ROWS = IDS.map((id, n) =>
  row({article_id: `art-${id}`, assignment_id: id, queue_rank: n + 1, title: `Title ${id}`, first_author: `${id}, X`}),
);

type Decision = ScreeningDecisionCreate['decision'];
/** An answer in words, with its main reason: "exclude: Wrong outcome". */
type Answer = string;
type Mine = NonNullable<ScreeningAssignmentRead['my_decision']>;

const REASONS = ['Wrong outcome', 'Wrong population'];
const OFFERED: Record<ScreeningPhase, readonly Answer[]> = {
  title_abstract: ['include', 'exclude', 'maybe'],
  full_text: ['include', 'not_retrieved', ...REASONS.map((reason) => `exclude: ${reason}`)],
};
const answerOf = (decision: Decision, reason?: string | null): Answer => (reason ? `${decision}: ${reason}` : decision);
const partsOf = (answer: Answer) => {
  const [decision, exclusionReason] = answer.split(': ');
  return {decision: decision as Decision, exclusionReason};
};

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

const inFull = (
  kind: 'answer' | 'ruling',
  id: string,
  body: Pick<ScreeningArbitrationCreate, 'decision' | 'exclusion_reason' | 'rationale' | 'ai_suggestion_id'>,
) => `${kind} ${id}:${answerOf(body.decision!, body.exclusion_reason)} "${body.rationale ?? ''}" on ${body.ai_suggestion_id}`;

/** The server's rules for one phase; two answers on a record stay held, so its author may still undo. */
function serverOf(random: Random, phase: ScreeningPhase, twoPeople: boolean, chosenAtStart: boolean, confirmed: boolean) {
  const mine = new Map<string, Mine>();
  const theirs = new Set<string>();
  /** My answers that count, the newest last. */
  let order: string[] = [];
  const log: string[] = [];
  /** Records whose two answers differ and show: nobody undoes them any more. */
  const differ = new Set<string>();
  const rulings = new Map<string, {id: string; decision: Decision; reason: string | null; mine: boolean}>();
  /** The colleague's rulings that mine replaced. */
  const overruled: string[] = [];
  const ruled: string[] = [];
  /** Each stored write in full: what, with which note, on which suggestion. */
  const stored: string[] = [];
  /** How often the suggestion, or the colleague's answer, was made again. */
  const made = new Map<string, number>();
  const again = (what: string) => void made.set(what, (made.get(what) ?? 0) + 1);
  const suggestionOf = (id: string) => `s-${id}-${made.get(`s ${id}`) ?? 0}`;
  const peerOf = (id: string) => `p-${id}-${made.get(`p ${id}`) ?? 0}`;
  const state = {confirmed, calm: false, writes: 0, mostWrites: 0, sent: [] as string[], limitedUntil: 0, reasons: [...REASONS]};
  /** The person's own sorted list, and whether the reads give it. */
  const sorting = {ids: [...IDS], learned: 0, isOn: false};
  /** Whether a sorted list brought the record, as each stored answer said. */
  const marks: string[] = [];

  const refuse = (code: string) => new ApiError(code, code, 409);
  const read = (id: string): ScreeningAssignmentRead => {
    const answer = mine.get(id) ?? null;
    const decided = !twoPeople && (answer !== null || theirs.has(id));
    const ruling = rulings.get(id);
    const common = {
      ...assignmentFor(ROWS.find((candidate) => candidate.assignment_id === id)!),
      my_decision: answer,
      ai_suggestion: {id: suggestionOf(id)} as ScreeningAssignmentRead['ai_suggestion'],
    };
    if (differ.has(id)) {
      return {
        ...common,
        status: ruling ? 'decided' : 'conflict',
        can_resolve: true,
        ruling_id: ruling?.id ?? null,
        peer_decisions: [{id: peerOf(id)} as ScreeningAssignmentRead['peer_decisions'][number]],
        outcome: ruling
          ? {kind: 'arbitrated', decision: ruling.decision, exclusion_reason: ruling.reason, reasons_differ: false, settled_by_me: ruling.mine}
          : null,
      };
    }
    return {
      ...common,
      status: decided ? 'decided' : answer ? 'awaiting_others' : 'awaiting_me',
      can_change: !twoPeople && answer !== null,
      outcome: decided
        ? {kind: 'solo', decision: answer?.decision ?? 'exclude', exclusion_reason: answer?.exclusion_reason ?? null, reasons_differ: false, settled_by_me: false}
        : null,
    };
  };
  const undoable = () => {
    const id = order.at(-1);
    return id === undefined || differ.has(id) ? null : {assignment_id: id, decision_id: mine.get(id)!.id};
  };
  const STATUS = {include: 'included', exclude: 'excluded', maybe: 'maybe', not_retrieved: 'not_retrieved'} as const;
  const list = (): ScreeningRecordsRead => ({
    ...records(
      ROWS.map((source) => {
        const {status, my_decision: answer, outcome} = read(source.assignment_id!);
        return {
          ...source,
          my_place: sorting.isOn ? sorting.ids.indexOf(source.assignment_id!) : null,
          status: outcome
            ? STATUS[outcome.decision]
            : ({awaiting_me: 'to_screen', conflict: 'conflict'} as const)[status as 'conflict'] ?? 'waiting',
          my_decision: answer?.decision ?? null,
          my_answered_at: answer?.created_at ?? null,
          outcome: outcome?.decision ?? null,
          outcome_kind: outcome?.kind ?? null,
          second_look: null,
        };
      }),
      phase,
    ),
    // The first answer of a project stores who decides.
    reviewer_count: chosenAtStart || log.length > 0 || theirs.size > 0 ? (twoPeople ? 2 : 1) : null,
    my_order_at: sorting.isOn ? `order ${sorting.learned}` : null,
    undoable: undoable(),
  });
  const offers = (reason: string | null) => {
    if (reason && !state.reasons.includes(reason)) throw refuse('SCREENING_UNKNOWN_EXCLUSION_REASON');
  };
  const decide = (id: string, body: ScreeningDecisionCreate) => {
    if (!state.confirmed) throw refuse('SCREENING_CONFIRM_NEEDED');
    const before = mine.get(id);
    const note = body.rationale ?? null;
    const reason = body.exclusion_reason ?? null;
    if (before?.decision === body.decision && before.exclusion_reason === reason && before.rationale === note) return read(id);
    if (reason !== before?.exclusion_reason) offers(reason);
    if (before && twoPeople) throw refuse('SCREENING_DECISION_FINAL');
    if (!before && !twoPeople && theirs.has(id)) throw refuse('SCREENING_REVIEWER_CAP');
    if (body.ai_suggestion_id !== suggestionOf(id)) throw refuse('SCREENING_AI_SUGGESTION_STALE');
    log.push(`${id}:${answerOf(body.decision, reason)}`);
    stored.push(inFull('answer', id, body));
    marks.push(`${id} ${body.from_sorted_list ?? false}`);
    mine.set(id, {
      id: `d${log.length}`,
      decision: body.decision,
      exclusion_reason: reason,
      rationale: note,
      created_at: `t${log.length}`,
    } as Mine);
    order = [...order.filter((other) => other !== id), id];
    return read(id);
  };
  const rule = (id: string, body: ScreeningArbitrationCreate) => {
    if (!differ.has(id)) throw refuse('SCREENING_NOT_IN_CONFLICT');
    if (body.ruled_on_decision_ids.join() !== [mine.get(id)!.id, peerOf(id)].join()) throw refuse('SCREENING_STALE_DECISIONS');
    const stands = rulings.get(id);
    if (body.seen_ruling_id !== (stands?.id ?? null)) throw refuse('SCREENING_STALE_DECISIONS');
    if (body.ai_suggestion_id !== suggestionOf(id)) throw refuse('SCREENING_AI_SUGGESTION_STALE');
    const reason = body.exclusion_reason ?? null;
    if (![stands?.reason, mine.get(id)!.exclusion_reason].includes(reason)) offers(reason);
    if (stands && !stands.mine) overruled.push(stands.id);
    ruled.push(`${id}:${answerOf(body.decision!, reason)}`);
    stored.push(inFull('ruling', id, body));
    rulings.set(id, {id: `mine-${ruled.length}`, decision: body.decision!, reason, mine: true});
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

  service.fetchScreeningRecords.mockImplementation((_project: string, asked: ScreeningPhase) => {
    expect(asked).toBe(phase);
    return request(list);
  });
  service.fetchAssignment.mockImplementation((id: string) => request(() => read(id)));
  service.submitDecision.mockImplementation((id: string, body: ScreeningDecisionCreate) => {
    state.sent.push(`${auth.userId} ${id}`);
    return request(() => decide(id, body), true);
  });
  service.submitArbitration.mockImplementation((id: string, body: ScreeningArbitrationCreate) => {
    state.sent.push(`${auth.userId} rule ${id}`);
    return request(() => rule(id, body), true);
  });
  service.undoAnswer.mockImplementation((_project: string, body: {phase: ScreeningPhase; decision_id: string}) => {
    expect(body.phase).toBe(phase);
    state.sent.push(`${auth.userId} undo`);
    return request(() => undo(body.decision_id), true);
  });
  return {state, log, mine, theirs, differ, rulings, overruled, ruled, stored, marks, sorting, again, read, undoable, list};
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** One run: random work for a while, then the network is good and the person ends what is open. */
async function run(
  seed: number,
  {accountChange = false, phase = 'title_abstract'}: {accountChange?: boolean; phase?: ScreeningPhase} = {},
) {
  const listKey = screeningKeys.records('p1', phase);
  const offered = OFFERED[phase];
  const random = randomOf(seed);
  /** Beside `random`, so that everything else is as it would be without a sorted list. */
  const orders = randomOf(seed + 7_000_000);
  const twoPeople = random.chance(0.5);
  // Who decides is chosen before anything is at full text.
  const chosenAtStart = phase === 'full_text' || twoPeople || random.chance(0.6);
  const server = serverOf(random, phase, twoPeople, chosenAtStart, chosenAtStart || random.chance(0.6));
  const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
  client.setQueryData(screeningKeys.config('p1'), ftConfig());
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  let queue!: AnswerQueue;
  const mount = () => {
    const view = renderHook(
      () => {
        const held = useAnswerQueue('p1', phase);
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
  const chosen = new Map<string, Answer | null>();
  const choices: string[] = [];
  /** Said as refused, or an undo whose response was lost: what the server has is what stands. */
  const open = new Set<string>();
  /** The note that goes with it, and what was last settled, by record. */
  const noted = new Map<string, string>();
  const settled = new Map<string, Answer>();
  const settlings: string[] = [];
  /** The rulings that were on screen when the person settled a record. */
  const seenRulings = new Set<string>();
  /** Everything the person gave, in full, with the suggestion that was on screen. */
  const given = new Set<string>();
  const story: string[] = [];
  const problem = (what: string) =>
    `seed ${seed}: ${what}\n${story.join('\n')}\nserver: ${server.log.join(' ')}\nqueue: ${JSON.stringify(queue.snapshot())}`;

  const choose = (id: string, decision: Answer, replaces: boolean) => {
    chosen.set(id, decision);
    // An answer in the place of one that was not saved goes before the one that waited behind it.
    const last = choices.reduce((found, choice, at) => (choice.startsWith(`${id}:`) ? at : found), -1);
    choices.splice(replaces ? last + 1 : choices.length, 0, `${id}:${decision}`);
    open.delete(id);
  };
  const cached = (id: string) => client.getQueryData<ScreeningAssignmentRead>(screeningKeys.assignment(id));
  const refOf = (id: string) => ({id, articleId: `art-${id}`, name: id, rank: IDS.indexOf(id) + 1, order: null});
  /** What is on screen goes with the answer: the note and the suggestion. */
  const give = (kind: 'answer' | 'ruling', id: string, answer: Answer, note: string) => {
    const {decision, exclusionReason} = partsOf(answer);
    const aiSuggestionId = cached(id)!.ai_suggestion!.id;
    given.add(inFull(kind, id, {decision, exclusion_reason: exclusionReason, rationale: note, ai_suggestion_id: aiSuggestionId}));
    return {decision, exclusionReason, note, aiSuggestionId};
  };
  const noteOf = (id: string) => queue.snapshot().notes[id] ?? cached(id)?.my_decision?.rationale ?? '';
  const write = (id: string) => act(() => queue.keepNote(id, `note ${story.length}`));
  /** The note of an answer that was not saved is written again: Retry sends this one. */
  const editFailed = () => {
    const {failed} = queue.snapshot();
    if (!failed?.retry) return;
    const {id} = failed.record;
    write(id);
    const note = noteOf(id);
    const kind = failed.kind === 'ruling' ? 'ruling' : 'answer';
    const answer = answerOf(failed.decision, failed.exclusionReason);
    [...given]
      .filter((each) => each.startsWith(`${kind} ${id}:${answer} `))
      .forEach((each) => given.add(each.replace(/".*"/, `"${note}"`)));
    if (kind === 'answer') {
      noted.set(id, note);
      // One that did arrive is stored a second time, with this note.
      choose(id, answer, true);
    } else settlings.push(`${id}:${answer}`);
    story.push(`${Date.now()} edits the note of ${id}: ${note}`);
  };

  /** An answer dropped although nobody else had answered the record. */
  const dropped: string[] = [];
  /** After an undo without a response, only the next list read tells what Undo takes back. */
  let untold = false;
  /** How the list on screen was ordered each time a record opened. */
  const openings = new Map<string, Set<boolean>>();
  let seenTurn = 0;
  const seeOpening = () => {
    const {open: record, turn} = queue.snapshot();
    if (!record || turn === seenTurn) return;
    seenTurn = turn;
    const isSorted = client.getQueryData<ScreeningRecordsRead>(listKey)?.my_order_at != null;
    openings.set(record.id, (openings.get(record.id) ?? new Set()).add(isSorted));
  };
  const marked = new Set<string>();
  const watch = queue.subscribe(() => {
    const {notice, undoable} = queue.snapshot();
    seeOpening();
    if (undoable !== null) untold = false;
    else if (notice?.kind === 'undone') untold = true;
    if (notice?.kind !== 'refused') return;
    const {id} = notice.record;
    const {code} = notice.error as ApiError;
    // The colleague closed the record: with an answer where one decides, or with one that differs.
    const byColleague =
      (['SCREENING_REVIEWER_CAP', 'RECORD_CHANGED'].includes(code) && !twoPeople && server.theirs.has(id)) ||
      (code === 'SCREENING_DECISION_FINAL' && server.differ.has(id));
    // An undo: its response was lost, or the one before it had arrived after all.
    const ofUndo = !code.startsWith('SCREENING_') || code === 'SCREENING_NOT_LAST_ANSWER';
    const settledToo = code === 'SETTLED_BY_COLLEAGUE' && server.rulings.has(id);
    if (!byColleague && !ofUndo && !settledToo) dropped.push(`${id} ${code}`);
    open.add(id);
  });
  const press = () => {
    const {open: record, failed} = queue.snapshot();
    // Nothing is answered before its text is there.
    if (!record || !cached(record.id)) return;
    // The field is closed while the record is about to give way to the next one; a change that was not
    // saved has its own screen.
    const writable = !queue.snapshot().leaving && (failed === null || failed.kind === 'answer');
    if (random.chance(0.3) && writable) write(record.id);
    const note = noteOf(record.id);
    const decision = random.of(offered);
    let taken = false;
    act(() => {
      taken = queue.answer(record.id, give('answer', record.id, decision, note));
    });
    if (taken) {
      const isSorted = record.order !== null;
      expect([...openings.get(record.id)!], problem(`${record.id} was never brought so`)).toContain(isSorted);
      marked.add(`${record.id} ${isSorted}`);
      choose(record.id, decision, failed !== null);
      noted.set(record.id, note);
    }
    story.push(`${Date.now()} press ${record.id}:${decision} ${taken}`);
  };
  const check = () => {
    const now = queue.snapshot();
    const id = now.open?.id;
    if (id && !now.unsaved && !now.saving && !open.has(id)) {
      expect(chosen.get(id) ?? null, problem(`${id} is open and already answered`)).toBeNull();
    }
    // An answer that shows cannot be undone any more, which only a later list read tells.
    const told = !server.differ.has(now.undoable?.assignment_id ?? '');
    const quiet = told && !now.unsaved && !now.saving && open.size === 0 && now.loaded && !untold;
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
    if (failed || saving || !cached(id)?.can_change || chosen.get(id) == null) return;
    const before = chosen.get(id)!;
    const noteBefore = noted.get(id)!;
    if (random.chance(0.3)) write(id);
    const note = noteOf(id);
    // Keep writes nothing.
    const decision = random.of(offered.filter((other) => other !== before));
    act(() => {
      choose(id, decision, false);
      noted.set(id, note);
      void queue
        .change(refOf(id), give('answer', id, decision, note))
        .then((stored) => {
          // Not stored and not kept as failed: it was given up behind another failure, and the caller told.
          if (!stored && queue.snapshot().failed?.record.id !== id && !open.has(id)) {
            chosen.set(id, before);
            noted.set(id, noteBefore);
          }
          story.push(`${Date.now()} changed ${stored}`);
        });
    });
    story.push(`${Date.now()} change ${id}:${decision}`);
  };

  const settle = () => {
    const {failed, saving} = queue.snapshot();
    const ready = [...server.differ].filter((each) => cached(each)?.can_resolve);
    if (failed || saving || ready.length === 0) return;
    const id = random.of(ready);
    const {outcome, my_decision: mine, peer_decisions: peers} = cached(id)!;
    const decision = random.of(
      offered.filter((other) => other !== (outcome && answerOf(outcome.decision, outcome.exclusion_reason))),
    );
    if (random.chance(0.3)) write(id);
    ruleOn(id, decision, [mine!.id, ...peers.map((peer) => peer.id)]);
  };
  const ruleOn = (id: string, decision: Answer, ruledOn: string[]) => {
    const seen = cached(id)!.ruling_id;
    if (seen) seenRulings.add(seen);
    const before = settled.get(id);
    settled.set(id, decision);
    settlings.push(`${id}:${decision}`);
    act(() => {
      void queue
        .rule(refOf(id), {...give('ruling', id, decision, queue.snapshot().notes[id] ?? ''), ruledOn, seen})
        .then((stored) => {
          story.push(`${Date.now()} settled ${stored}`);
          if (stored || queue.snapshot().failed?.record.id === id) return;
          if (before) settled.set(id, before);
          else settled.delete(id);
        });
    });
    story.push(`${Date.now()} settle ${id}:${decision}`);
  };
  /** What stood stays, after another one failed: Keep. */
  const keep = () => {
    const {failed} = queue.snapshot();
    if (!failed || failed.kind === 'answer') return;
    const {id} = failed.record;
    const {my_decision: mine, outcome, peer_decisions: peers, can_change: canChange, ruling_id: seen} = cached(id)!;
    if (failed.kind === 'change' && canChange) {
      const stands = answerOf(mine!.decision, mine!.exclusion_reason);
      choose(id, stands, false);
      noted.set(id, mine!.rationale ?? '');
      const answer = give('answer', id, stands, mine!.rationale ?? '');
      act(() => void queue.change(refOf(id), {...answer, keeps: true}));
    } else if (failed.kind === 'ruling' && outcome) {
      const stands = answerOf(outcome.decision, outcome.exclusion_reason);
      settled.set(id, stands);
      settlings.push(`${id}:${stands}`);
      const ruledOn = [mine!.id, ...peers.map((peer) => peer.id)];
      if (seen) seenRulings.add(seen);
      act(() => void queue.rule(refOf(id), {...give('ruling', id, stands, ''), ruledOn, seen, keeps: true}));
    }
    story.push(`${Date.now()} keep ${id}`);
  };
  /** It was given on something that changed, so it is given again on what shows now. */
  const giveAgain = () => {
    const {failed} = queue.snapshot();
    if (!failed || failed.retry) return;
    const {id} = failed.record;
    const {code} = failed.error as ApiError;
    let decision = answerOf(failed.decision, failed.exclusionReason);
    // Its reason left the protocol: another one is picked.
    if (code === 'SCREENING_UNKNOWN_EXCLUSION_REASON') {
      decision = answerOf('exclude', server.state.reasons[0]);
      if (failed.kind !== 'ruling') choose(id, decision, true);
    }
    if (failed.kind === 'ruling') {
      const {my_decision: mine, peer_decisions: peers} = cached(id)!;
      ruleOn(id, decision, [mine!.id, ...peers.map((peer) => peer.id)]);
      return;
    }
    const note = noteOf(id);
    noted.set(id, note);
    const answer = give('answer', id, decision, note);
    act(() => void queue.change(refOf(id), answer));
    story.push(`${Date.now()} given again ${id}:${decision}`);
  };

  const theirRuling = () => {
    const answer = phase === 'full_text' ? random.of(offered) : random.of(['include', 'exclude']);
    const {decision, exclusionReason} = partsOf(answer);
    return {decision, reason: exclusionReason ?? null};
  };
  const shows = (id: string) => {
    server.theirs.add(id);
    server.differ.add(id);
    act(() => void client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
    act(() => void client.prefetchQuery({...assignmentQueryOptions(id), staleTime: 0}));
  };
  // Second look may have something to settle from the start.
  if (twoPeople && random.chance(0.5)) {
    for (const id of ['a8', 'a9']) {
      server.mine.set(id, {id: `d-${id}`, decision: 'exclude', exclusion_reason: null, rationale: null, created_at: 't0'} as Mine);
      chosen.set(id, 'exclude');
      noted.set(id, '');
      shows(id);
    }
  }
  await pass(random.upTo(1500));
  const steps = 15 + random.upTo(25);
  for (let step = 0; step < steps; step += 1) {
    if (phase === 'full_text' && random.chance(0.05)) {
      server.state.reasons = server.state.reasons.length > 1 ? [random.of(REASONS)] : [...REASONS];
      story.push(`${Date.now()} the protocol offers ${server.state.reasons.join()}`);
    }
    if (view && phase === 'full_text' && random.chance(0.05)) act(() => queue.skip());
    if (phase === 'title_abstract' && orders.chance(0.15)) {
      const {sorting} = server;
      if (sorting.learned === 0 || orders.chance(0.6)) {
        sorting.ids = IDS.map((id) => ({id, at: orders.upTo(1000)})).sort((a, b) => a.at - b.at).map(({id}) => id);
        sorting.learned += 1;
        sorting.isOn = true;
      } else sorting.isOn = !sorting.isOn;
      story.push(`${Date.now()} the list is ${sorting.isOn ? `${sorting.learned}: ${sorting.ids.join()}` : 'not sorted'}`);
    }
    const what = random.upTo(160);
    if (what >= 100) {
      const id = random.of(IDS);
      if (what < 104) {
        story.push(`${Date.now()} the suggestion of ${id} is made again`);
        server.again(`s ${id}`);
      } else if (what < 113) {
        // The colleague answers one of mine differently, and both show.
        const answered = [...server.mine.keys()];
        if (twoPeople && answered.length > 0) {
          const shown = random.of(answered);
          story.push(`${Date.now()} differ ${shown}`);
          shows(shown);
        }
      } else if (what < 116) {
        const shown = [...server.differ].at(-1);
        if (shown && random.chance(0.5)) server.again(`p ${shown}`);
        else if (shown) server.rulings.set(shown, {id: `theirs-${step}`, ...theirRuling(), mine: false});
        story.push(`${Date.now()} colleague on ${shown}`);
      } else if (what < 118) {
        server.state.confirmed = true;
        story.push(`${Date.now()} a manager confirms`);
      } else if (!view) continue;
      else if (what < 121) editFailed();
      else if (what < 124) keep();
      else if (what < 127) giveAgain();
      else settle();
    } else if (what < 77) {
      if (!view) continue;
      if (what < 45) press();
      else if (what < 55) undo();
      else if (what < 62) {
        if (random.chance(0.5)) editFailed();
        act(() => void queue.retry());
      } else if (what < 67) act(() => queue.step(random.of([1, -1])));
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
  server.state.confirmed = true;
  if (!view) mount();
  act(() => queue.hold(false));
  await pass(90_000);
  for (let tries = 0; queue.snapshot().failed && tries < 5; tries += 1) {
    if (queue.snapshot().failed!.retry) act(() => void queue.retry());
    else giveAgain();
    await pass(90_000);
  }
  expect(queue.snapshot(), problem('not at rest')).toMatchObject({unsaved: false, saving: false, failed: null});
  check();
  for (const id of IDS) {
    if (open.has(id)) continue;
    const mine = server.mine.get(id);
    expect(mine ? answerOf(mine.decision, mine.exclusion_reason) : null, problem(`${id} is not what was chosen last`)).toBe(chosen.get(id) ?? null);
    if (server.mine.has(id)) {
      expect(server.mine.get(id)!.rationale ?? '', problem(`the note of ${id}`)).toBe(noted.get(id));
    }
  }
  settled.forEach((decision, id) => {
    const ruling = server.rulings.get(id);
    if (open.has(id) || !ruling?.mine) return;
    expect(answerOf(ruling.decision, ruling.reason), problem(`${id} is not settled as it was last`)).toBe(decision);
  });
  for (const each of server.stored) expect([...given], problem('stored, but never given like that')).toContain(each);
  for (const id of server.overruled) expect([...seenRulings], problem('overruled a colleague unseen')).toContain(id);
  expect(dropped, problem('an answer was dropped')).toEqual([]);
  // A change, given outside the queue, says nothing of a sorted list.
  for (const mark of server.marks) {
    if (mark.endsWith('true')) expect([...marked], problem('a sorted list did not bring it')).toContain(mark);
  }
  // The first answer on a record is the one that tells how it came.
  for (const id of openings.keys()) {
    const first = server.marks.find((mark) => mark.startsWith(`${id} `));
    if (first) expect([...marked], problem('the mark of the first answer')).toContain(first);
  }
  // In order, and nothing that was never chosen.
  let at = 0;
  for (const entry of server.log.filter((line) => !line.endsWith(':undo'))) {
    at = choices.indexOf(entry, at) + 1;
    expect(at, problem(`${entry} was not chosen, or is out of order`)).toBeGreaterThan(0);
  }
  at = 0;
  // One that did arrive is stored again by Retry when the colleague settled it in between.
  for (const entry of server.ruled.filter((each, n, all) => each !== all[n - 1])) {
    at = settlings.indexOf(entry, at) + 1;
    expect(at, problem(`${entry} was not settled so, or is out of order`)).toBeGreaterThan(0);
  }
  expect(server.state.mostWrites, problem('two writes at once')).toBeLessThanOrEqual(1);
  // The colleague's answers reach the list with its next read; mine are there at once.
  const mineIn = ({rows}: ScreeningRecordsRead) => rows.filter((r) => !open.has(r.assignment_id!)).map((r) => [r.assignment_id, r.my_decision]);
  const listed = client.getQueryData<ScreeningRecordsRead>(listKey);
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
  it.each(seeds(200_001, 120))('seed %i at full text, with reasons', (seed) => run(seed, {phase: 'full_text'}));
  it.each(seeds(100_001, 30))('seed %i: nothing is sent for another account', (seed) => run(seed, {accountChange: true}));
});
