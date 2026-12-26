import {first, pointsTo, type ParsedRisRecord} from '@/lib/risParser';
import type {SearchSource} from '@/lib/search/sources';

/** The source by the marks its site leaves in a record (search module design, section 12). */
function sourceOf(record: ParsedRisRecord): SearchSource | null {
  if (pointsTo(record, 'UR', 'embase.com')) return 'embase';
  if (pointsTo(record, 'UR', 'scopus.com')) return 'scopus';
  if (first(record, 'AN')?.startsWith('WOS:')) return 'wos';
  // The BVS portal also exports other databases, and names them in DB.
  if (pointsTo(record, 'DP', 'bvsalud.org') && (first(record, 'DB') ?? 'LILACS') === 'LILACS') return 'lilacs';
  if (first(record, 'SF') === 'ClinicalTrials.gov') return 'clinicaltrials';
  return null;
}

/** The one source all the records come from; null when they differ or any of them has no known mark. */
export function guessSource(records: ParsedRisRecord[]): SearchSource | null {
  if (records.length === 0) return null;
  const source = sourceOf(records[0]);
  return records.every((record) => sourceOf(record) === source) ? source : null;
}

/**
 * How many records of the BVS portal name each database in DB, largest first;
 * empty unless they name more than one. Other sites use DB in another way.
 * A record with no DB names none and is left out, so the counts can add up to
 * less than the file (`guessSource` takes such a record for LILACS).
 */
export function bvsDatabaseCounts(records: ParsedRisRecord[]): {name: string; count: number}[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    const name = pointsTo(record, 'DP', 'bvsalud.org') ? first(record, 'DB') : null;
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size < 2) return [];
  return [...counts]
    .map(([name, count]) => ({name, count}))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
