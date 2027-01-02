/** What the answer queue of `answerQueue.ts` takes, tells and holds. */
import type {GivenAnswer} from '@/lib/screening/answerWrite';
import type {ListedRecord, RecordRef} from '@/lib/screening/queueList';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningDecisionCreate,
  ScreeningRecordsRead,
  ScreeningUndoResult,
} from '@/services/screeningService';

export type Undoable = NonNullable<ScreeningRecordsRead['undoable']>;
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
  /** Nothing was answered, changed or taken back since. */
  isNewest: boolean;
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
  /** One of them still waits for its answer. */
  noteWaits: boolean;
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
