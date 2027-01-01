/**
 * The ONE rule of "published before, and not in this version": the article had
 * an answer there before it was reopened, and nobody asked about here has dealt
 * with it. Kept, changed and deliberately cleared all count as dealt with. The
 * server counts the same at every publish (`published_dropped_gate.py`).
 */
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { parseCoordKey, type Coord } from '@/lib/runs/coord';

export function unkeptPublished(
  /** What was published before the reopen, by `coordKey`. */
  before: Readonly<Record<string, unknown>>,
  dealtWith: (key: string) => boolean,
): Coord[] {
  return Object.keys(before)
    .filter((key) => !isValueEmpty(before[key]) && !dealtWith(key))
    .map(parseCoordKey);
}
