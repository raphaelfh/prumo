/**
 * Every write of one person in one phase of one project, held outside the screens so that no change
 * of view loses one. It knows no React and no query cache: `useAnswerQueue` joins it to both.
 *
 * The states of an answer:
 * - **waiting**: pressed, behind the one on its way. The next record is already open.
 * - **sending**: on its way, one at a time. A 429 stays here and is sent again every 5 s for 60 s.
 *   With one sending and one waiting, no other answer is taken.
 * - **stored**: the server returned the record; the answer leaves the queue.
 * - **failed**: not known to be stored. Its record comes back, and nothing else is sent before it is
 *   stored. Retry, or another answer on that record, reads the record first: what did arrive is not
 *   sent again. A note edited meanwhile goes with it. `retry: false` means the answer was given on
 *   something that changed: answer again.
 * - **refused**: the record takes no answer any more. Said once, dropped, and the queue goes on.
 *
 * A ruling names the one its author saw, and the server refuses it when a colleague has made another
 * since: theirs is said, and stands until the person, who now sees it, decides again.
 *
 * At title and abstract the list may be the person's own sorted one, or by AI match, and a new one can
 * come at any time (`queueList`). It changes what comes next, never the open record; only one that no
 * screen has `shown` and no Undo brought gives way as the records start or stop to go by AI match. An answer says
 * whether the person's own sorted list brought its record, as it was when that record opened.
 *
 * An undo, a change and a ruling run alone: from the press no answer is taken, what is pending ends,
 * then they are sent. The first answer of a project keeps its record open until it is stored,
 * because that save is what starts screening. `close` (another account) drops everything: nothing
 * more is sent, and a late response changes nothing.
 */
import {
  bodyOf,
  canTake,
  hasArrived,
  isStored,
  rationaleOf,
  settledByColleague,
  type DecisionWrite,
  type GivenAnswer,
  type Sent,
  type Write,
} from '@/lib/screening/answerWrite';
import {answerFailure, SETTLED_BY_COLLEAGUE} from '@/lib/screening/errors';
import {createQueueList, type ListedRecord, type RecordRef} from '@/lib/screening/queueList';
import {recordName} from '@/lib/screening/recordMeta';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningDecisionCreate,
  ScreeningRecordsRead,
  ScreeningUndoResult,
} from '@/services/screeningService';

const RESEND_MS = 5_000;
const GIVE_UP_MS = 60_000;
const REST_MS = 2_000;
const READ_EVERY_MS = 15_000;
const AHEAD = 3;

type Undoable = NonNullable<ScreeningRecordsRead['undoable']>;
type Decision = ScreeningDecisionCreate['decision'];

/** An answer given outside the queue. */
export interface GivenAgain extends GivenAnswer {
  /**
   * The answer that stands is kept after another one failed: nothing is sent, and Undo stays where it
   * was, unless that other one did arrive.
   */
  keeps?: boolean;
  /** To resolve from the AI: the answer of this id is kept, and stored anew. */
  confirms?: string;
}

/** What a ruling is made on, as it stood on screen. */
export interface RuledOn {
  /** The decisions. */
  ruledOn: string[];
  /** The ruling that stood, null for none; left out when the server did not say. */
  seen?: string | null;
  /** To resolve from the AI opened it. */
  door?: boolean;
}

export type GivenRuling = GivenAgain & RuledOn;

/** What a write, or a read made for one, says about a record. */
export interface RecordChange {
  read: ScreeningAssignmentRead;
  /** The answer Undo would now take back; left out when that did not change. */
  undoable?: Undoable | null;
}

export interface AnswerQueueDeps {
  send(assignmentId: string, body: ScreeningDecisionCreate): Promise<ScreeningAssignmentRead>;
  check(assignmentId: string): Promise<ScreeningAssignmentRead>;
  undo(decisionId: string): Promise<ScreeningUndoResult>;
  rule(assignmentId: string, body: ScreeningArbitrationCreate): Promise<ScreeningAssignmentRead>;
  now(): number;
  /** Puts what the server returned where the screens read it. */
  wrote(change: RecordChange): void;
  /** Reads the list again. `anew`: a read already on its way is too old to serve. */
  readList(anew: boolean): void;
  /** The queue was closed. */
  ended(): void;
}

export interface AnswerRefusal {
  kind: 'refused';
  record: RecordRef;
  error: unknown;
}

export type AnswerNotice =
  | {kind: 'saved'; record: RecordRef; decision: Decision; exclusionReason: string | null}
  | {kind: 'not_saved'; record: RecordRef; error: unknown}
  | AnswerRefusal
  /** `not_taken`: pressed while two are being saved. */
  | {kind: 'undone' | 'gone' | 'not_taken'; record: RecordRef};

export interface FailedAnswer {
  kind: 'answer' | 'change' | 'ruling';
  record: RecordRef;
  decision: Decision;
  exclusionReason: string | null;
  /** What a ruling was made on; null for an answer of mine. */
  on: RuledOn | null;
  error: unknown;
  /** Retry can store it; else it has to be given again. */
  retry: boolean;
}

/** A ruling this person gave here, and when. */
export interface GivenSettlement {
  record: RecordRef;
  decision: Decision;
  exclusionReason: string | null;
  at: number;
}

export interface AnswerQueueState {
  /** The queue's open record; null when none is left (`loaded`) or the list is not read yet. */
  open: RecordRef | null;
  /** Grows each time a record opens, also when the same one comes back: the quiet starts again. */
  turn: number;
  /** The next records, to be read before they open. */
  ahead: readonly RecordRef[];
  /** How many still wait, the open one among them; an answer on its way waits no more. */
  left: number;
  loaded: boolean;
  /** No answer is taken now because of the ones being saved. */
  saving: boolean;
  /** An answer, a change, a ruling or an undo is not stored yet. */
  unsaved: boolean;
  /** The newest answer on its way: the one Undo would take back. Never a ruling. */
  given: {record: RecordRef; decision: Decision; exclusionReason: string | null} | null;
  /** The last ruling that was stored; none of an earlier visit. */
  settled: GivenSettlement | null;
  /** The open record gives its place up when what is on its way ends. */
  leaving: boolean;
  /** The notes typed, by assignment id, each kept until its answer is stored, and back when that is undone. */
  notes: Readonly<Record<string, string>>;
  failed: FailedAnswer | null;
  undoable: Undoable | null;
  /** The last read of the list failed: what is shown may be out of date. */
  listStale: boolean;
  /** The last thing worth saying; a new object each time. */
  notice: AnswerNotice | null;
}

export interface AnswerQueue {
  snapshot(): AnswerQueueState;
  subscribe(listener: () => void): () => void;
  /** Answers the open record. False: not taken, and nothing is sent. */
  answer(assignmentId: string, given: GivenAnswer): boolean;
  /** Answers a record outside the queue, or replaces the answer given to it. True once it is stored. */
  change(record: RecordRef, given: GivenAgain): Promise<boolean>;
  /** Records what was agreed, on the decisions `ruledOn`. True once it is stored. */
  rule(record: RecordRef, given: GivenRuling): Promise<boolean>;
  /** Takes back the last answer, one still being saved included. True once its record waits again and is open; where the AI's decision stands again it does not. */
  undo(): Promise<boolean>;
  retry(): Promise<boolean>;
  /** Moves to the next (1) or the previous (-1) record without answering. */
  step(by: 1 | -1): void;
  /** Opens the next record, from the first one skipped again at the end. Stores nothing; the only one left stays. */
  skip(): void;
  keepNote(assignmentId: string, note: string): void;
  /** The open record is on the reading screen. */
  shown(): void;
  /** While a note is typed the open record is not replaced. */
  hold(typing: boolean): void;
  /** The last Screening screen is gone. */
  leave(): void;
  /** A point in time, for `begun`. `ofList`: a read of the list begins. */
  mark(ofList?: boolean): number;
  /** The list, true to every write so far; `begun` is the mark of when its read began, `order` that of its records, `by` as theirs. */
  list(read: {
    records: ListedRecord[];
    order: string | null;
    by?: RecordRef['by'];
    undoable: Undoable | null;
    started: boolean;
    begun: number;
  }): void;
  /** The read of the list failed. */
  unread(): void;
  /** One record was read from the server. */
  seen(read: ScreeningAssignmentRead): void;
  /** The server gives one record no more. */
  lost(assignmentId: string): void;
  close(): void;
}

export function createAnswerQueue(deps: AnswerQueueDeps): AnswerQueue {
  const listed = createQueueList();
  let loaded = false;
  let started = false;
  let closed = false;
  let typing = false;

  let open: RecordRef | null = null;
  let turn = 0;
  /** Where the person was at each undo, to go on from there. */
  let resume: RecordRef[] = [];

  let sending: Write | null = null;
  let waiting: DecisionWrite | null = null;
  let failed: {write: Write; error: unknown; again: boolean} | null = null;
  /** The failed record has still to come back: a note was being typed. */
  let comesBack = false;
  /** What runs alone, from its press to its end. */
  let alone: {write: Write | null; begun: boolean; begin(): void; drop(): void} | null = null;
  let undoable: Undoable | null = null;
  let settled: GivenSettlement | null = null;
  let notice: AnswerNotice | null = null;

  /** Records that take no answer, by the mark of when that was learned: an older list may still offer them. */
  const skipped = new Map<string, number>();
  /** Records that were read while they waited for this person: one that goes then is worth saying. */
  const readable = new Set<string>();
  /** Records the list was read again for: one it goes on offering is not asked for in circles. */
  const askedFor = new Set<string>();
  let notes: Readonly<Record<string, string>> = {};
  /** The note stored with each answer of mine that was read or sent, by decision id: Undo gives it back. */
  const storedNotes = new Map<string, string>();
  let marks = 0;
  let readAt = deps.now();
  /** Something was written since the list was read. */
  let behind = false;
  let listStale = false;
  let rest: ReturnType<typeof setTimeout> | undefined;

  const listeners = new Set<() => void>();

  const queueWrites = () => [sending, waiting, failed?.write].filter((write) => write?.kind === 'answer');
  const isPending = (id: string) => queueWrites().some((write) => write?.record.id === id);
  const left = () => listed.left((id) => !skipped.has(id) && !isPending(id));
  const isSaving = () =>
    alone !== null || (sending !== null && (waiting !== null || sending.stays || sending.kind !== 'answer'));

  const build = (): AnswerQueueState => {
    const others = left().filter(({id}) => id !== open?.id);
    const newest = waiting ?? sending;
    const given = newest?.kind === 'ruling' ? null : newest;
    return {
      open,
      turn,
      ahead: listed.onward(open, others).slice(0, AHEAD),
      left: others.length + (open === null ? 0 : 1),
      loaded,
      saving: isSaving(),
      unsaved: sending !== null || waiting !== null || failed !== null || alone !== null,
      given: given && {
        record: given.record,
        decision: given.body.decision,
        exclusionReason: given.body.exclusion_reason ?? null,
      },
      settled,
      leaving: (alone !== null && alone.write === null) || (sending !== null && sending.stays && sending.record.id === open?.id),
      notes,
      failed: failed && {
        kind: failed.write.kind,
        record: failed.write.record,
        decision: failed.write.body.decision,
        exclusionReason: failed.write.body.exclusion_reason ?? null,
        on:
          failed.write.kind === 'ruling'
            ? {
                ruledOn: failed.write.body.ruled_on_decision_ids,
                seen: failed.write.body.seen_ruling_id,
                ...(failed.write.door && {door: true}),
              }
            : null,
        error: failed.error,
        retry: !failed.again,
      },
      undoable,
      listStale,
      notice,
    };
  };
  let state = build();
  const emit = () => {
    state = build();
    listeners.forEach((listener) => listener());
  };

  const go = (record: RecordRef | null) => {
    open = record;
    listed.opened(record?.id);
    turn += 1;
  };
  /** The record to open after `from`: where an undo was pressed, else the next in order, from the start again at the end. */
  const following = (from: RecordRef): RecordRef | null => {
    const rows = left().filter(({id}) => id !== from.id);
    while (resume.length > 0) {
      const back = resume.pop();
      if (back && rows.some(({id}) => id === back.id)) return back;
    }
    return listed.onward(from, rows)[0] ?? null;
  };
  /** Every move the person did not ask for. None happens while they type. */
  const settle = () => {
    if (typing || closed) return;
    if (failed?.write.kind === 'answer') {
      if (comesBack) go(failed.write.record);
      comesBack = false;
      return;
    }
    if (open === null) {
      const [first] = left();
      if (first) go(first);
      return;
    }
    const {id} = open;
    if (isPending(id) || (!skipped.has(id) && listed.find(id)?.awaitsMe)) return;
    // Its answer, given from a list, or a refusal has already said why.
    const isSaid = (notice?.kind === 'saved' || notice?.kind === 'refused') && notice.record.id === id;
    if (readable.has(id) && !isSaid) notice = {kind: 'gone', record: open};
    go(following(open));
  };

  const learnNote = ({my_decision: mine}: ScreeningAssignmentRead) => {
    if (mine?.rationale) storedNotes.set(mine.id, mine.rationale);
  };

  const readList = (anew: boolean) => {
    clearTimeout(rest);
    behind = false;
    readAt = deps.now();
    deps.readList(anew);
  };
  const restLater = () => {
    clearTimeout(rest);
    if (closed || sending || alone || !behind) return;
    rest = setTimeout(() => readList(true), REST_MS);
  };

  /** The answer of `call`, sent again by itself while the server asks to wait. Rejects once the queue is closed. */
  async function patiently<T>(call: () => Promise<T>): Promise<T> {
    let since: number | null = null;
    for (;;) {
      if (closed) throw new Error('closed');
      try {
        return await call();
      } catch (error) {
        since ??= deps.now();
        if (closed || answerFailure(error) !== 'wait' || deps.now() - since >= GIVE_UP_MS) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RESEND_MS));
    }
  }

  /** `kept`: what stood before still stands, and nothing was stored. */
  async function store(write: Write): Promise<{read: ScreeningAssignmentRead; kept: boolean}> {
    const {id} = write.record;
    if (write.check) {
      const read = await patiently(() => deps.check(id));
      const isTheirs = write.kind === 'ruling' && !write.keeps && read.outcome?.settled_by_me === false;
      if (hasArrived(write, read)) {
        const theirs = isTheirs ? settledByColleague(write, read) : null;
        if (theirs) {
          deps.wrote({read});
          throw theirs;
        }
        if (write.kind !== 'ruling' || !(write.renoted || isTheirs)) return {read, kept: write.keeps};
      }
      // An earlier try of mine did arrive: this one replaces it.
      if (write.kind === 'ruling' && read.outcome?.settled_by_me && read.ruling_id) {
        write.body = {...write.body, seen_ruling_id: read.ruling_id};
      }
      const mine = read.my_decision;
      // An earlier try did arrive and the person chose another answer since. Where an answer cannot be
      // replaced (two people decide), it is taken back first; only ever one that this queue sent.
      if (write.kind !== 'ruling' && mine && !read.can_change && write.lost.some((body) => isStored(body, read))) {
        await patiently(() => deps.undo(mine.id));
      }
    }
    const read = await patiently(() =>
      write.kind === 'ruling' ? deps.rule(id, write.body) : deps.send(id, write.body),
    );
    return {read, kept: false};
  }

  function onStored(write: Write, read: ScreeningAssignmentRead, kept: boolean) {
    const {record} = write;
    const first = !started;
    started = true;
    behind = true;
    learnNote(read);
    let undoes: Undoable | null | undefined;
    if (kept) undoes = undefined;
    else if (write.kind === 'ruling') {
      if (undoable?.assignment_id === record.id) undoes = null;
    } else if (read.my_decision) {
      write.decisionId = read.my_decision.id;
      undoes = {assignment_id: record.id, decision_id: read.my_decision.id};
    }
    if (undoes !== undefined) undoable = undoes;
    listed.set(record, false);
    const {[record.id]: _stored, ...others} = notes;
    notes = others;
    const {decision, exclusion_reason: reason} = write.body;
    notice = {kind: 'saved', record, decision, exclusionReason: reason ?? null};
    if (write.kind === 'ruling' && !kept) settled = {record, decision, exclusionReason: reason ?? null, at: deps.now()};
    if (write.stays && open?.id === record.id) {
      if (write.check) resume = [];
      go(write.check ? (left()[0] ?? null) : following(record));
    }
    deps.wrote({read, undoable: undoes});
    // The choice of who decides was stored with it.
    if (first) readList(true);
    else if (deps.now() - readAt >= READ_EVERY_MS) readList(false);
  }

  /** The record takes no answer any more. */
  function onRefused(write: Write, error: unknown) {
    if (write.kind === 'answer') skipped.set(write.record.id, ++marks);
    notice = {kind: 'refused', record: write.record, error};
    readList(true);
  }

  function onFailed(write: Write, error: unknown, again: boolean) {
    failed = {write, error, again};
    notice = {kind: 'not_saved', record: write.record, error};
    if (write.kind === 'answer') {
      comesBack = true;
      resume = [];
    }
    // An undo pressed meanwhile was meant for this answer, or for one behind it.
    if (alone && alone.write !== write) alone.drop();
    alone = null;
  }

  async function save(write: Write) {
    let stored = false;
    try {
      const {read, kept} = await store(write);
      if (!closed) {
        sending = null;
        stored = true;
        onStored(write, read, kept);
      }
    } catch (error) {
      if (write.kind !== 'ruling' && answerFailure(error) === 'send_again') write.lost.push(write.body);
      const verdict = await judge(write, error);
      sending = null;
      if (!closed && verdict.is === 'refused') onRefused(write, verdict.error);
      else if (!closed) onFailed(write, verdict.error, verdict.is === 'again');
    }
    if (closed) {
      write.done(false);
      return;
    }
    if (alone?.write === write) alone = null;
    settle();
    pump();
    restLater();
    emit();
    write.done(stored);
  }

  /** What a failure means for this answer, after reading the record again where that is needed. */
  async function judge(write: Write, error: unknown): Promise<{is: 'refused' | 'failed' | 'again'; error: unknown}> {
    const failure = answerFailure(error);
    if (failure === 'go_on') return {is: 'refused', error};
    if (closed || failure !== 'look_again') return {is: 'failed', error};
    try {
      const read = await patiently(() => deps.check(write.record.id));
      if (closed) return {is: 'failed', error};
      deps.wrote({read});
      const theirs = settledByColleague(write, read);
      const takes = canTake(write, read);
      if (theirs) return {is: takes && theirs.code !== SETTLED_BY_COLLEAGUE ? 'again' : 'refused', error: theirs};
      return {is: takes ? 'again' : 'refused', error};
    } catch (unreadable) {
      // Not read again, so nobody may be told that it was. Retry reads it first.
      return {is: 'failed', error: unreadable};
    }
  }

  function transmit(write: Write) {
    sending = write;
    void save(write);
  }

  /** Sends what is next: the waiting answer, then what runs alone. Nothing after a failure. */
  function pump() {
    if (closed || sending || failed) return;
    if (waiting) {
      const write = waiting;
      waiting = null;
      transmit(write);
    } else if (alone && !alone.begun) {
      alone.begun = true;
      alone.begin();
    }
  }

  const unsent = (record: RecordRef, keeps = false): Sent => ({
    record,
    check: false,
    stays: false,
    keeps,
    draft: notes[record.id],
    decisionId: null,
    done: () => undefined,
  });
  const decisionWrite = (kind: 'answer' | 'change', record: RecordRef, given: GivenAgain): DecisionWrite => ({
    ...unsent(record, given.keeps),
    kind,
    body: {...bodyOf(given), ...(given.confirms && {confirms_decision_id: given.confirms})},
    lost: [],
  });

  /** Sends `write` for the failed one, after reading what the server holds. */
  function resend(write: Write): Promise<boolean> {
    return new Promise((done) => {
      const before = failed?.write;
      if (write.kind !== 'ruling' && before && before.kind !== 'ruling') {
        write.lost = before.lost;
        // Given on another screen, it is still the first answer on what a sorted list brought.
        if (before.body.from_sorted_list) write.body = {...write.body, from_sorted_list: true};
      }
      if (write.kind === 'ruling' && before?.kind === 'ruling' && before.keeps === write.keeps) {
        write.renoted = before.renoted || before.body.rationale !== write.body.rationale;
      }
      Object.assign(write, {check: true, stays: true, done});
      failed = null;
      comesBack = false;
      clearTimeout(rest);
      transmit(write);
      emit();
    });
  }

  /** A change or a ruling: alone, or in the place of whatever failed on the same record. */
  function runAlone(write: Write): Promise<boolean> {
    if (closed || alone) return Promise.resolve(false);
    if (failed) {
      return failed.write.record.id === write.record.id ? resend(write) : Promise.resolve(false);
    }
    return new Promise((done) => {
      write.done = done;
      alone = {write, begun: false, begin: () => transmit(write), drop: () => done(false)};
      clearTimeout(rest);
      pump();
      emit();
    });
  }

  /** An undo without a response may have arrived: then the record holds no answer of mine. */
  async function undoneAfterAll(id: string): Promise<ScreeningUndoResult | null> {
    try {
      const assignment = await patiently(() => deps.check(id));
      return assignment.my_decision === null ? {assignment, undoable: null} : null;
    } catch {
      return null;
    }
  }

  async function takeBack(record: RecordRef | undefined, decisionId: string): Promise<boolean> {
    let error: unknown = null;
    let result: ScreeningUndoResult | null = null;
    let reopens = false;
    try {
      result = await patiently(() => deps.undo(decisionId));
    } catch (reason) {
      error = reason;
      if (record && answerFailure(reason) === 'send_again') result = await undoneAfterAll(record.id);
    }
    if (closed) return false;
    alone = null;
    behind = true;
    if (result) {
      const {assignment} = result;
      const {article} = assignment;
      const undone = record ?? {
        id: assignment.id,
        articleId: article.id,
        name: recordName(article.authors?.[0] ?? null, article.publication_year, article.title),
        rank: -1,
        order: null,
      };
      undoable = result.undoable;
      // The AI's decision stands again: nobody is asked about the record.
      reopens = assignment.outcome?.kind !== 'ai';
      skipped.delete(undone.id);
      if (reopens) readable.add(undone.id);
      listed.set(undone, reopens);
      const note = storedNotes.get(decisionId);
      if (note !== undefined && notes[undone.id] === undefined) notes = {...notes, [undone.id]: note};
      if (reopens) {
        if (open && open.id !== undone.id) resume.push(open);
        go(undone);
        listed.shown();
      }
      notice = {kind: 'undone', record: undone};
      deps.wrote({read: assignment, undoable: result.undoable});
      // Only the list knows the answer before it.
      if (error) readList(true);
    } else {
      if (record) notice = {kind: 'refused', record, error};
      readList(true);
    }
    settle();
    restLater();
    emit();
    return reopens;
  }

  /** The person may leave the open record without an answer. */
  const canMove = () => !closed && !failed && !alone && !sending?.stays;

  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    answer(assignmentId, given) {
      if (closed || !open || open.id !== assignmentId) return false;
      if (isSaving()) {
        // Once, however often it is pressed.
        if (notice?.kind !== 'not_taken') {
          notice = {kind: 'not_taken', record: open};
          emit();
        }
        return false;
      }
      const write = decisionWrite('answer', open, given);
      if (open.order !== null && !open.by) write.body.from_sorted_list = true;
      if (failed) {
        if (failed.write.kind !== 'answer' || failed.write.record.id !== assignmentId) return false;
        void resend(write);
        return true;
      }
      write.stays = !started;
      clearTimeout(rest);
      waiting = write;
      pump();
      if (!write.stays) go(following(write.record));
      emit();
      return true;
    },
    change: (record, given) => runAlone(decisionWrite('change', record, given)),
    rule: (record, {ruledOn, seen, door = false, ...given}) =>
      runAlone({
        ...unsent(record, given.keeps),
        kind: 'ruling',
        body: {
          ...bodyOf(given),
          ruled_on_decision_ids: ruledOn,
          ...(seen === undefined ? {} : {seen_ruling_id: seen}),
        },
        renoted: false,
        door,
      }),
    undo() {
      const target = waiting ?? sending;
      if (closed || alone || failed || (!target && !undoable)) return Promise.resolve(false);
      return new Promise((done) => {
        const begin = () => {
          const last = target ? target.decisionId : undoable?.decision_id;
          if (last) {
            const id = target?.record.id ?? undoable?.assignment_id;
            void takeBack(listed.find(id), last).then(done);
          } else {
            // The answer it was pressed for was refused: an earlier one is not taken back for it.
            alone = null;
            done(false);
          }
        };
        alone = {write: null, begun: false, begin, drop: () => done(false)};
        clearTimeout(rest);
        pump();
        emit();
      });
    },
    retry() {
      if (closed || !failed || failed.again) return Promise.resolve(false);
      const {write} = failed;
      const draft = notes[write.record.id];
      if (draft === write.draft) return resend(write);
      const {rationale} = rationaleOf(draft);
      return resend(
        write.kind === 'ruling'
          ? {...write, draft, body: {...write.body, rationale}}
          : {...write, draft, body: {...write.body, rationale}},
      );
    },
    step(by) {
      if (!open || !canMove()) return;
      const from = open;
      const rows = left().filter(({id}) => id !== from.id);
      const target = by === 1 ? listed.next(from, rows) : listed.previous(from, rows);
      if (!target) return;
      resume = [];
      if (by === 1) listed.pass(from);
      go(target);
      emit();
    },
    skip() {
      if (!open || !canMove()) return;
      const target = following(open);
      if (!target) return;
      go(target);
      emit();
    },
    keepNote(assignmentId, note) {
      if (closed) return;
      notes = {...notes, [assignmentId]: note};
      emit();
    },
    shown: listed.shown,
    hold(next) {
      if (typing === next) return;
      typing = next;
      settle();
      emit();
    },
    leave() {
      typing = false;
      settle();
      emit();
      if (!closed && behind) readList(true);
    },
    mark(ofList = false) {
      if (ofList) readAt = deps.now();
      return ++marks;
    },
    list(read) {
      if (closed) return;
      const givesWay = listed.read(read.records, read.order, read.by);
      // The first of the new list takes its place.
      if (givesWay && !typing && !failed && !alone && !sending) open = null;
      loaded = true;
      listStale = false;
      undoable = read.undoable;
      started ||= read.started;
      skipped.forEach((learned, id) => {
        if (learned < read.begun) skipped.delete(id);
      });
      settle();
      emit();
    },
    unread() {
      if (closed) return;
      listStale = true;
      emit();
    },
    seen(read) {
      if (closed) return;
      learnNote(read);
      if (read.status === 'awaiting_me') {
        readable.add(read.id);
        return;
      }
      if (isPending(read.id) || skipped.has(read.id) || !listed.find(read.id)?.awaitsMe) return;
      skipped.set(read.id, ++marks);
      settle();
      readList(false);
      emit();
    },
    lost(id) {
      if (closed || isPending(id) || skipped.has(id) || !listed.find(id)) return;
      skipped.set(id, ++marks);
      if (open?.id === id) readable.add(id);
      settle();
      if (!askedFor.has(id)) readList(false);
      askedFor.add(id);
      emit();
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(rest);
      alone?.drop();
      listed.clear();
      resume = [];
      notes = {};
      storedNotes.clear();
      loaded = false;
      listStale = false;
      open = null;
      sending = null;
      waiting = null;
      failed = null;
      alone = null;
      undoable = null;
      settled = null;
      notice = null;
      deps.ended();
      emit();
    },
  };
}
