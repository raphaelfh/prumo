/** The searches and the databases of the protocol, as one row per source. Display only: it changes no count. */
import {sourceOfName} from '@/lib/search/sourceNames';
import type {SearchSource} from '@/lib/search/sources';
import type {SearchRow} from '@/services/searchService';

export interface SourceGroup {
  key: string;
  source: SearchSource;
  /** The name of an `other` source. */
  label: string | null;
  /** The protocol names it. */
  planned: boolean;
  /** Its newest live run. */
  newest: SearchRow | null;
  /** Its other live runs, newest first. */
  others: SearchRow[];
  /** Its withdrawn runs, newest first. */
  withdrawn: SearchRow[];
  /** One of `others` did not import all its records. */
  earlierUnfinished: boolean;
  /** `planned`: waits for a first live run, whether the protocol names it or not. */
  state: 'action' | 'planned' | 'done' | 'withdrawn';
}

/** In the order they stand when nothing else orders them. */
const REGISTERS: readonly SearchSource[] = ['clinicaltrials', 'ictrp'];
const STATES: readonly SourceGroup['state'][] = ['action', 'planned', 'done', 'withdrawn'];

/** What makes two names one source; `source` can also be a way in, as the counts have it (`ris`, `zotero`). */
export const keyOf = (source: string, label: string | null | undefined) =>
  source === 'other' ? `other:${(label ?? '').trim().toLowerCase()}` : source;

/** Its import failed, can be tried again, or left a file not complete. One under way is none of these. */
const unfinished = ({import_run: run, files}: SearchRow) =>
  run?.status === 'failed' || run?.can_retry === true || files.some((file) => !file.complete);

/** The one rule for what is a study register: only an `other` source is told by the kind of its search. */
export const isRegister = (source: string, kind: string | null | undefined): boolean =>
  source === 'other' ? kind === 'register' : REGISTERS.some((register) => register === source);

/** An `other` source stands where its newest run says; one never searched is a database. */
const inRegisters = ({source, newest, withdrawn}: SourceGroup): boolean =>
  isRegister(source, (newest ?? withdrawn[0])?.kind);

/**
 * `databases` are the names in the protocol, in its order. `pubmed` shows PubMed's row even when it is
 * not named there; the two registers always have one.
 */
export function sourceGroups(
  searches: SearchRow[],
  databases: string[],
  pubmed: boolean,
): {databases: SourceGroup[]; registers: SourceGroup[]} {
  const groups = new Map<string, SourceGroup>();
  const groupOf = (source: SearchSource, label: string | null, planned: boolean): SourceGroup => {
    const key = keyOf(source, label);
    const found = groups.get(key);
    if (found) return found;
    const made: SourceGroup = {
      key,
      source,
      label,
      planned,
      newest: null,
      others: [],
      withdrawn: [],
      earlierUnfinished: false,
      state: 'withdrawn',
    };
    groups.set(key, made);
    return made;
  };

  const named = databases.filter((name) => name.trim()).map(sourceOfName);
  // Not named, PubMed comes first: it is the one that runs here.
  if (pubmed && !named.some(({source}) => source === 'pubmed')) groupOf('pubmed', null, false);
  for (const {source, label} of named) groupOf(source, label, true);
  for (const register of REGISTERS) groupOf(register, null, false);
  // All of these wait for a first live run; a source known only from a search does not.
  const waiting = new Set(groups.keys());

  // Stable: searches of one day keep the server's order, newest logged first.
  const newestFirst = [...searches].sort((a, b) => b.searched_on.localeCompare(a.searched_on));
  for (const row of newestFirst) {
    const group = groupOf(row.source, row.source_label, false);
    if (row.withdrawn_at) group.withdrawn.push(row);
    else if (group.newest) group.others.push(row);
    else group.newest = row;
  }

  for (const group of groups.values()) {
    const {newest, others} = group;
    group.earlierUnfinished = others.some(unfinished);
    if (newest) group.state = group.earlierUnfinished || unfinished(newest) ? 'action' : 'done';
    else if (waiting.has(group.key)) group.state = 'planned';
  }

  // Those that wait keep the order above, the others go by their newest run.
  const place = ({newest, withdrawn, state}: SourceGroup) =>
    state === 'planned' ? 0 : newestFirst.indexOf(newest ?? withdrawn[0]);
  const ordered = [...groups.values()].sort(
    (a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || place(a) - place(b),
  );
  return {
    databases: ordered.filter((group) => !inRegisters(group)),
    registers: ordered.filter(inRegisters),
  };
}
