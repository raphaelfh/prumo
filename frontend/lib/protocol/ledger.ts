/**
 * What the page knows about the read its form stands on: the read itself, the clashes
 * waiting for a choice, the choices already made, a save the server refused. Pure.
 *
 * One rule runs through every change of read: never send a save measured from a read the
 * user did not see, and never let a text typed over one stored value land over another
 * without the user being asked. A save always carries the base of `ledger.read`, which is
 * the read the surviving edits were last answered against (ADR 0027, brief of Task 3).
 */
import {
  applyEdits,
  editsOf,
  fieldsOf,
  isFieldKey,
  readValue,
  sameValue,
  type Edits,
  type FieldValue,
  type ProtocolClash,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type ProtocolRead,
  type ProtocolSave,
} from '@/lib/protocol/fields';

export interface Ledger {
  /** What the form was last filled from: text, base_version, marks, needs. */
  read: ProtocolRead;
  /** Waiting for a choice. */
  clashes: ProtocolClash[];
  /** "Keep mine" was chosen over this stored value. */
  kept: ProtocolClash[];
  /** A save the server refused, waiting for the choice. */
  refused: {note: string} | null;
  /** "Fill it in myself" was used. */
  started: boolean;
}

export const newLedger = (read: ProtocolRead): Ledger => ({read, clashes: [], kept: [], refused: null, started: false});

const keys = (edits: Edits): ProtocolFieldKey[] => Object.keys(edits) as ProtocolFieldKey[];

/**
 * What the form holds that is not stored: the leaves that differ from the read, plus every field in
 * a clash or kept (whatever its value: choosing over a stored text is an edit even when the text is
 * the one the page was read with), plus every field `sent` by a write in flight whose form value is
 * no longer what was sent (an undo is an edit measured against the newer read).
 */
export function editsIn(values: ProtocolDocument, ledger: Ledger, sent?: Edits): Edits {
  const edits = editsOf(values, ledger.read);
  for (const {key} of [...ledger.clashes, ...ledger.kept]) {
    if (isFieldKey(key)) edits[key] = readValue(values, key);
  }
  if (sent) {
    for (const key of keys(sent)) {
      const mine = readValue(values, key);
      if (!sameValue(mine, sent[key] as FieldValue, key)) edits[key] = mine;
    }
  }
  return edits;
}

const sameRead = (a: ProtocolRead, b: ProtocolRead): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** A background read: taken only when nothing is edited and it is not older than the one in use. */
export function adopt(ledger: Ledger, read: ProtocolRead, edits: Edits): Ledger {
  if (keys(edits).length > 0 || read.base_version < ledger.read.base_version) return ledger;
  const clean = ledger.clashes.length === 0 && ledger.kept.length === 0 && ledger.refused === null;
  if (clean && sameRead(read, ledger.read)) return ledger;
  return {...newLedger(read), started: ledger.started};
}

/** The server refused a save: these clashes wait for a choice; what was kept before stays kept. */
export function refuse(ledger: Ledger, clashes: ProtocolClash[], note: string): Ledger {
  const asked = new Set(clashes.map((clash) => clash.key));
  return {...ledger, clashes, kept: ledger.kept.filter((entry) => !asked.has(entry.key)), refused: {note}};
}

/** "Keep mine": the clashes become choices. A refused save stays, for the resend. */
export function keep(ledger: Ledger): Ledger {
  const replaced = new Set(ledger.clashes.map((clash) => clash.key));
  return {...ledger, clashes: [], kept: [...ledger.kept.filter((entry) => !replaced.has(entry.key)), ...ledger.clashes]};
}

interface Change {
  /** Set after a save or restore: what that request carried. Absent for Load latest. */
  sent?: Edits;
  /** Load latest: what was edited when it was clicked; a clashed field typed in since is asked about again. */
  asked?: Edits;
  /** Load latest keeping my value for these (they were chosen with Keep mine): they are not given up. */
  mine?: ProtocolFieldKey[];
}

function carry(ledger: Ledger, edits: Edits, read: ProtocolRead, {sent, asked, mine = []}: Change) {
  const waiting = new Set(ledger.clashes.map((clash) => clash.key as ProtocolFieldKey));
  const survivors: Edits = {};
  const clashes: ProtocolClash[] = [];
  for (const key of keys(edits)) {
    const value = edits[key] as FieldValue;
    const now = readValue(read.document, key);
    if (sameValue(value, now, key)) continue;
    let again = false;
    if (sent) {
      if (key in sent && sameValue(value, sent[key] as FieldValue, key)) continue;
    } else if (waiting.has(key) && !mine.includes(key)) {
      // Load latest on a clash: theirs is taken, unless the text was typed after the click.
      if (!asked || !(key in asked) || sameValue(value, asked[key] as FieldValue, key)) continue;
      again = true;
    }
    survivors[key] = value;
    // What the user last saw stored under this text: what was sent, what was kept over, or the old read.
    const seen =
      sent && key in sent
        ? (sent[key] as FieldValue)
        : (ledger.kept.find((entry) => entry.key === key)?.current ?? readValue(ledger.read.document, key));
    if (again || !sameValue(seen, now, key)) clashes.push({key, current: now});
  }
  return {
    ledger: {...ledger, read, clashes, kept: [], refused: null},
    values: applyEdits(read.document, survivors),
  };
}

/** After a save or restore answered with `read`: `sent` is what that request carried. */
export function settle(ledger: Ledger, edits: Edits, read: ProtocolRead, sent: Edits) {
  return carry(ledger, edits, read, {sent});
}

/** Load latest: theirs for every waiting clash; any other edit over a value that moved becomes a clash. */
export function rebase(ledger: Ledger, edits: Edits, read: ProtocolRead, change: Omit<Change, 'sent'> = {}) {
  return carry(ledger, edits, read, change);
}

/** The body of a save. The base is that of the read the form stands on, whatever a refusal said. */
export function saveBody(ledger: Ledger, edits: Edits, note: string): ProtocolSave {
  return {
    base_version: ledger.read.base_version,
    fields: fieldsOf(edits),
    note: note.trim() ? note : null,
    keep: ledger.kept,
  };
}
