/**
 * What the page knows about the read its form stands on: the read itself, the clashes
 * waiting for a choice, the choices already made, a save the server refused. Pure.
 *
 * One rule runs through every change of read: never send a save measured from a read the
 * user did not see, and never let a text typed over one stored value land over another
 * without the user being asked. A save always carries the base of `ledger.read`, which is
 * the read the surviving edits were last answered against (ADR 0027, brief of Task 3).
 *
 * A clash that waits for a choice is answered by the choice only: Keep mine, Load latest, Discard, or
 * the colleague's text becoming mine. A landing that did not send its field leaves it waiting, though
 * the read it lands may already hold their text.
 *
 * A second rule, for criteria: a move edits two lists, and each is answered on its own. When a
 * newer read replaces the list the form showed a criterion in (theirs taken, or a list holding no
 * edit), the removal from the other list must not be saved alone, which would delete it from both.
 * The rule follows from the values: no record of moves. For the same reason a save that takes a
 * criterion out of a list on the strength of a copy it does not carry is measured from a newer read
 * first (`needsNewBase`): that copy may be gone on the server.
 */
import {CRITERIA_COLUMNS, placeBack} from '@/lib/protocol/criteria';
import {
  applyEdits,
  editsOf,
  fieldsOf,
  isFieldKey,
  listItems,
  PROTOCOL_FIELDS,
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

/** Nothing outside the section Searches is stored. The previous API does not say: then an empty protocol. */
export const isUnstarted = (read: ProtocolRead): boolean => read.is_unstarted ?? read.is_empty;

/** An unsaved edit of a field outside the section Searches. */
export const editsOutsideSearches = (edits: Edits): boolean =>
  keys(edits).some((key) => PROTOCOL_FIELDS[key].section !== 'searches');

/**
 * Whether a finished AI draft waits for the person: an edit outside the section Searches, or an edit
 * there with a clash or a refused save still to settle. What the page does with the draft and what it
 * says about it both ask this.
 */
export const holdsDraftBack = (edits: Edits, ledger: Ledger): boolean =>
  editsOutsideSearches(edits) || (keys(edits).length > 0 && (ledger.clashes.length > 0 || ledger.refused !== null));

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

/** The criteria lists of one side each: a criterion only ever moves within one of them. */
const SIDES = (['inclusion', 'exclusion'] as const).map((side) => CRITERIA_COLUMNS.map((column) => column[side]));

/**
 * Whether the page must read again before it sends `sent`. Either a kept field is back to the text
 * the page was read with (the server skips a value equal to the base it is sent), or a criteria list
 * drops a criterion that, among the lists of its side, only one the save does not carry still shows.
 */
export function needsNewBase(ledger: Ledger, values: ProtocolDocument, sent: Edits): boolean {
  const read = (key: ProtocolFieldKey) => readValue(ledger.read.document, key);
  if (ledger.kept.some((entry) => {
    const key = entry.key as ProtocolFieldKey;
    return key in sent && sameValue(sent[key] as FieldValue, read(key), key);
  })) return true;
  const holds = (value: FieldValue, item: string) => listItems(value as string[]).includes(item);
  return SIDES.some((lists) =>
    lists.some((list) => {
      if (!(list in sent)) return false;
      // What was last seen stored there: what was kept over, or the read.
      const seen = (ledger.kept.find((entry) => entry.key === list)?.current ?? read(list)) as string[];
      return listItems(seen).some(
        (item) =>
          !lists.some((other) => other in sent && holds(sent[other] as FieldValue, item)) &&
          lists.some((other) => !(other in sent) && holds(readValue(values, other), item)),
      );
    }),
  );
}

interface Change {
  /** Set after a save or restore: what that request carried. Absent for Load latest. */
  sent?: Edits;
  /** Load latest: what was edited when it was clicked; a clashed field typed in since is asked about again. */
  asked?: Edits;
}

/**
 * The surviving edits, with each criterion the form showed (`shown`) that would now be in no list of
 * its side put back in the list of that side which stores it and from which an edit removed it.
 * `putBack` says which went where, for the page to tell.
 */
function bringHome(survivors: Edits, shown: ProtocolDocument, read: ProtocolRead) {
  const home = {...survivors};
  const putBack: {key: ProtocolFieldKey; text: string}[] = [];
  const stored = (key: ProtocolFieldKey) => readValue(read.document, key) as string[];
  const now = (key: ProtocolFieldKey) => (home[key] as string[] | undefined) ?? stored(key);
  for (const lists of SIDES) {
    for (const item of lists.flatMap((list) => listItems(readValue(shown, list) as string[]))) {
      if (lists.some((list) => listItems(now(list)).includes(item))) continue;
      const from = lists.find((list) => list in home && listItems(stored(list)).includes(item));
      if (!from) continue;
      home[from] = placeBack(now(from), item, stored(from));
      putBack.push({key: from, text: item});
      if (sameValue(home[from] as FieldValue, stored(from), from)) delete home[from];
    }
  }
  return {edited: home, putBack};
}

/** The criteria that stand in two lists of their side in `after` and did not in `before`. */
export function nowInTwo(before: ProtocolDocument, after: ProtocolDocument): {text: string; keys: ProtocolFieldKey[]}[] {
  const items = (document: ProtocolDocument, key: ProtocolFieldKey) => listItems(readValue(document, key) as string[]);
  return SIDES.flatMap((lists) =>
    [...new Set(lists.flatMap((list) => items(after, list)))].flatMap((text) => {
      const keys = lists.filter((list) => items(after, list).includes(text));
      const twiceBefore = lists.filter((list) => items(before, list).includes(text)).length > 1;
      return keys.length > 1 && !twiceBefore ? [{text, keys}] : [];
    }),
  );
}

function carry(ledger: Ledger, edits: Edits, read: ProtocolRead, {sent, asked}: Change) {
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
    } else if (waiting.has(key)) {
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
    const unanswered = waiting.has(key) && !(sent && key in sent);
    if (again || unanswered || !sameValue(seen, now, key)) clashes.push({key, current: now});
  }
  const {edited, putBack} = bringHome(survivors, applyEdits(ledger.read.document, edits), read);
  return {
    putBack,
    // A list brought back to what is stored has nothing left to ask.
    ledger: {...ledger, read, clashes: clashes.filter(({key}) => key in edited), kept: [], refused: null},
    values: applyEdits(read.document, edited),
  };
}

/** A read landing that is no choice of theirs: after a write (`sent` is what it carried) or a refused one. */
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
