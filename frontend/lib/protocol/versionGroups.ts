/**
 * The history as the Versions dialog lists it: runs of one agent's writes folded into one entry, and
 * the start of screening as a line between the versions around it. Pure.
 */
import type {ProtocolVersionRead} from '@/lib/protocol/fields';

export type VersionEntry =
  | {kind: 'version'; version: ProtocolVersionRead}
  | {kind: 'agent-group'; versions: ProtocolVersionRead[]} // two or more, newest first
  | {kind: 'screening-began'; at: string};

const GROUP_GAP_MS = 10 * 60_000;

const time = (version: ProtocolVersionRead): number => new Date(version.created_at).getTime();

/**
 * Whether `older` belongs to the same run as the `newer` version after it: the same connection, the
 * very next number, at most ten minutes later, and neither of them marked. A rule over two
 * neighbours, so a page boundary never changes a group that lies inside the loaded versions. The
 * divider cuts a run where it falls.
 */
function continuesRun(newer: ProtocolVersionRead, older: ProtocolVersionRead, marked: number[]): boolean {
  // A mark is read under its own version's row.
  if (marked.includes(newer.number) || marked.includes(older.number)) return false;
  if (newer.origin !== 'agent' || older.origin !== 'agent') return false;
  if (newer.agent_connection_id === null || newer.agent_connection_id !== older.agent_connection_id) return false;
  if (newer.number !== older.number + 1) return false;
  return time(newer) - time(older) <= GROUP_GAP_MS;
}

/**
 * `items` are the loaded versions, newest first. The divider goes before the first version made
 * before screening began; when all of them were made after it, it goes last, but only once the whole
 * history is in (`isComplete`): an older page could still hold versions from before.
 */
export function versionEntries(
  items: ProtocolVersionRead[],
  screeningBeganAt: string | null,
  isComplete: boolean,
  /** The numbers of the versions that carry a mark. */
  marked: number[] = [],
): VersionEntry[] {
  const screening = screeningBeganAt === null ? null : new Date(screeningBeganAt).getTime();
  const entries: VersionEntry[] = [];
  let run: ProtocolVersionRead[] = [];
  let divided = screening === null;

  const flush = () => {
    if (run.length === 1) entries.push({kind: 'version', version: run[0]});
    else if (run.length > 1) entries.push({kind: 'agent-group', versions: run});
    run = [];
  };

  for (const version of items) {
    if (run.length > 0 && !continuesRun(run[run.length - 1], version, marked)) flush();
    if (!divided && screening !== null && time(version) < screening) {
      flush();
      entries.push({kind: 'screening-began', at: screeningBeganAt as string});
      divided = true;
    }
    run.push(version);
  }
  flush();
  if (!divided && isComplete) entries.push({kind: 'screening-began', at: screeningBeganAt as string});
  return entries;
}
