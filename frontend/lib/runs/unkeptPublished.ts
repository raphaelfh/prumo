/**
 * The ONE rule of "published before, and not in this version": the article had
 * an answer there before it was reopened, and there is none in its place now,
 * whether nobody touched it or it was erased, undone or cleared. The server
 * counts the same at every publish (`published_dropped_gate.py`).
 */
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { parseCoordKey, type Coord } from '@/lib/runs/coord';

export function unkeptPublished(
  /** What was published before the reopen, by `coordKey`. */
  before: Readonly<Record<string, unknown>>,
  answered: (key: string) => boolean,
): Coord[] {
  return Object.keys(before)
    .filter((key) => !isValueEmpty(before[key]) && !answered(key))
    .map(parseCoordKey);
}
