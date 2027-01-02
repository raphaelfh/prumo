/**
 * The list the answer queue reads by, in its order: at title and abstract it may be the person's own
 * sorted one, by AI match, or as a random check drew it, and a new one can come at any time. A place in another list means
 * nothing, so after a new order the next record is the first of the new list, and the way back is
 * through the records passed. What is open is the queue's own: nothing here moves it.
 */
export interface RecordRef {
  /** The assignment id. */
  id: string;
  articleId: string;
  /** Its short name, such as "Barros 2022". */
  name: string;
  /** Its place in the list that brought it. */
  rank: number;
  /** When that list was sorted for this person; null for the starting order, and for a record from another screen. */
  order: string | null;
  /** That list goes by AI match (AI first) or as a random check drew it, not by the person's own answers. */
  by?: 'match' | 'draw';
}

export interface ListedRecord extends RecordRef {
  /** It waits for this person's answer. */
  awaitsMe: boolean;
  /** …and is not kept out of the queue as a possible duplicate or as selected elsewhere. */
  queued: boolean;
}

export function createQueueList() {
  let records: ListedRecord[] = [];
  /** Of the list as last read. */
  let order: string | null = null;
  let goesBy: RecordRef['by'];
  /** The open record was on the reading screen. */
  let isShown = false;
  /** It was opened as the first of the list, by nobody's move. */
  let isFirst = false;
  /** The records left without an answer to go to the next, as they were open, the newest last. */
  let passed: RecordRef[] = [];

  const find = (id: string | undefined) => records.find((row) => row.id === id);
  /** Before every other for a record that another list brought. */
  const placeOf = (record: RecordRef) => (record.order === order ? record.rank : -1);
  /** Of a record that was opened: records that came or went since have moved it in the same order. */
  const placeNow = (record: RecordRef) => (record.order === order ? placeOf(find(record.id) ?? record) : -1);
  /** Where in `rows` the first one after `from` stands; -1 for none. */
  const nextAt = (from: RecordRef, rows: ListedRecord[]) => {
    const at = placeNow(from);
    return rows.findIndex((row) => placeOf(row) > at);
  };

  return {
    find,
    /** True when the open record gives way to the first of `next`: no screen has shown it, and it was opened as the first
     *  of an older list, or the list starts or stops to go by AI match or a draw. */
    read(next: ListedRecord[], at: string | null, by?: RecordRef['by']): boolean {
      records = next;
      order = at;
      const turned = by !== goesBy;
      goesBy = by;
      return !isShown && (isFirst || turned);
    },
    /** Nobody has come to the open record yet: whatever takes its place is the first again. */
    isUntouched: () => isFirst && !isShown,
    shown() {
      isShown = true;
    },
    /** The record keeps the place it has in the list, whichever screen it was written on. */
    set(record: RecordRef, waits: boolean) {
      const now = {awaitsMe: waits, queued: waits};
      records = find(record.id)
        ? records.map((other) => (other.id === record.id ? {...other, ...now} : other))
        : [...records, {...record, ...now}];
    },
    /** The records of the queue that `isLeft`, in order: what the `rows` below are taken from. */
    left: (isLeft: (id: string) => boolean) =>
      records.filter(({id, queued}) => queued && isLeft(id)).sort((a, b) => placeOf(a) - placeOf(b)),
    /** `rows` from the one after `from` on, then from the start. */
    onward(from: RecordRef | null, rows: ListedRecord[]): ListedRecord[] {
      const at = from ? nextAt(from, rows) : 0;
      return at > 0 ? [...rows.slice(at), ...rows.slice(0, at)] : rows;
    },
    next: (from: RecordRef, rows: ListedRecord[]): RecordRef | undefined => rows[nextAt(from, rows)],
    previous(from: RecordRef, rows: ListedRecord[]): RecordRef | undefined {
      const at = placeNow(from);
      return (
        rows.filter((row) => placeOf(row) < at).at(-1) ??
        // None stands before in this list: the ones passed in an older one do.
        passed.filter((record) => record.order !== order && rows.some(({id}) => id === record.id)).at(-1)
      );
    },
    pass: (record: RecordRef) => void passed.push(record),
    opened(id: string | undefined, asFirst: boolean) {
      isShown = false;
      isFirst = asFirst;
      passed = passed.filter((record) => record.id !== id);
    },
    clear() {
      records = [];
      passed = [];
    },
  };
}
