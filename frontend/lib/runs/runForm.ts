/**
 * The form of one run for one caller, and how a re-read of the run changes it.
 *
 * The same person may answer in a second tab, so a re-read can bring a newer
 * answer. Where this form still shows the answer it last knew, the newer one
 * takes its place. Where the person changed it here, their text stays and
 * remembers the decision it started from: the writer then refuses it instead of
 * overwriting an answer nobody on this page has seen.
 */
import type {ReviewerDecisionResponse, RunViewResponse} from '@/hooks/runs/types';
import {reviewerHistoriesByCoord} from '@/lib/extraction/proposalDecisionState';
import {currentValuesToValuesMap, publishedStatesToValuesMap} from '@/lib/extraction/publishedValues';
import {parseCoordKey} from '@/lib/runs/coord';
import {sameAnswer, stableStringify} from '@/lib/runs/valueEquality';

/** The stored answer of one coordinate, as this form last knew it. */
export interface Known {
  value: unknown;
  /** The AI proposal of the decision that holds it. */
  link: string | null;
  /** That decision; null where there is none. */
  head: string | null;
  /** The decision the answer on the form started from. Another one than `head`: it was overtaken. */
  startedFrom: string | null;
}

/** What one read of the run says the caller's form holds. */
export interface ServerRead {
  /** Edited in this stage: a re-read must respect what is typed. */
  edited: boolean;
  finalized: boolean;
  values: Record<string, unknown>;
  known: Record<string, Known>;
  decisionIds: ReadonlySet<string>;
  entries: string[];
}

export interface RunForm {
  scope: string;
  read: ServerRead;
  values: Record<string, unknown>;
  known: Record<string, Known>;
  /** The coordinates the last read changed on the form. */
  updated: string[];
  /** Entries removed since the form opened. */
  removed: ReadonlySet<string>;
}

const NONE_REMOVED: ReadonlySet<string> = new Set();
const NOTHING: Known = {value: undefined, link: null, head: null, startedFrom: null};

export const sameValue = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
export const overtaken = (known: Known | undefined): boolean => !!known && known.startedFrom !== known.head;

function serverValues(run: RunViewResponse | undefined, caller: string | null): Record<string, unknown> {
  const stage = run?.run.stage;
  if (!run) return {};
  if (stage === 'finalized') return publishedStatesToValuesMap(run.published_states);
  if ((stage === 'extract' || stage === 'consensus') && caller) return currentValuesToValuesMap(run.current_values);
  return {};
}

export function readRun(run: RunViewResponse | undefined, caller: string | null): ServerRead {
  const stage = run?.run.stage;
  const values = serverValues(run, caller);
  const histories = reviewerHistoriesByCoord(run?.decisions ?? [], caller, run?.run.id ?? '');
  const known: Record<string, Known> = {};
  for (const key of new Set([...Object.keys(values), ...histories.keys()])) {
    const head: ReviewerDecisionResponse | undefined = histories.get(key)?.at(-1);
    const id = head?.id ?? null;
    known[key] = {value: values[key], link: head?.proposal_record_id ?? null, head: id, startedFrom: id};
  }
  return {
    edited: stage === 'extract' || stage === 'consensus',
    finalized: stage === 'finalized',
    values,
    known,
    decisionIds: new Set((run?.decisions ?? []).map(d => d.id)),
    entries: (run?.instances ?? []).map(entry => entry.id),
  };
}

const replaced = (scope: string, read: ServerRead): RunForm =>
  ({scope, read, values: read.values, known: read.known, updated: read.finalized ? [] : Object.keys(read.values), removed: NONE_REMOVED});

/** Another scope, or a stage that is not edited, replaces the form. */
export function hydrate(prev: RunForm | null, scope: string, read: ServerRead): RunForm {
  if (!prev || prev.scope !== scope || !read.edited) return replaced(scope, read);
  const gone = prev.read.entries.filter(id => !read.entries.includes(id));
  // A write to a removed entry can only fail. An entry the view does not list YET (just added) is not one.
  const removed = gone.length > 0 ? new Set([...prev.removed, ...gone]) : prev.removed;
  const values = gone.length === 0 ? {...prev.values}
    : Object.fromEntries(Object.entries(prev.values).filter(([key]) => !removed.has(parseCoordKey(key).instanceId)));
  const known = {...prev.known};
  const updated: string[] = [];
  for (const [key, value] of Object.entries(read.values)) {
    if (removed.has(parseCoordKey(key).instanceId)) continue;
    const next = read.known[key];
    const before = known[key] ?? NOTHING;
    if (before.head !== null && key in values) {
      // Nothing new, or a read from before this tab's own save.
      if (next.head === before.head || !read.decisionIds.has(before.head)) continue;
    }
    const untouched = !(key in values) || (!overtaken(before) && sameValue(values[key], before.value));
    if (untouched || sameValue(values[key], value)) {
      if (!(key in values) || !sameValue(values[key], value)) updated.push(key);
      values[key] = value;
      known[key] = next;
    } else {
      known[key] = {...next, startedFrom: before.startedFrom};
    }
  }
  const changed = updated.length > 0 || gone.length > 0;
  return {scope, read, values: changed ? values : prev.values, known, updated: changed ? updated : prev.updated, removed};
}

/** The form where the run takes no answer from this person any more: what is stored is the answer, and what
 * was typed and never stored is `refused`. An answer saved here after the last read counts as stored. */
export function storedForm({read, values, known, removed}: RunForm): {values: Record<string, unknown>; refused: Record<string, unknown>} {
  const stored = {...read.values};
  for (const [key, {head, value}] of Object.entries(known)) {
    if (head !== null && !read.decisionIds.has(head) && !removed.has(parseCoordKey(key).instanceId)) stored[key] = value;
  }
  return {values: stored, refused: Object.fromEntries(Object.entries(values).filter(([key, value]) => !sameAnswer(stored[key], value)))};
}

/** The person goes on with what the form shows, on top of whatever is stored now. */
export function continueOver(form: RunForm, read: ServerRead): RunForm {
  const next = hydrate(form, form.scope, read);
  const known: Record<string, Known> = {};
  for (const [key, entry] of Object.entries(next.known)) {
    const stored = read.known[key];
    const head = stored ? stored.head : entry.head;
    known[key] = {...entry, head, startedFrom: head};
  }
  // `read` stays the screen's own, so its next re-read is still seen as one.
  return {...next, read: form.read, known};
}
