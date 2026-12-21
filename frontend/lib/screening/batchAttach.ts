/**
 * Pure rules of the batch PDF attach dialog: which role a file uploads with,
 * which entries are flagged, and the bounded upload pool. A target that
 * already has a MAIN, or that another entry also names, is flagged and starts
 * unselected; a selected entry uploads as MAIN only when it is the first
 * selected one for a target without a MAIN, otherwise as SUPPLEMENT.
 */
import {FILE_ROLES, type FileRole} from '@/lib/file-constants';
import type {FileMatchResult} from '@/services/articleFileMatchService';

export const BATCH_CONCURRENCY = 3;
export const MAX_BATCH_FILES = 100;

export interface AttachTarget {
  articleId: string;
  title: string;
  hasMain: boolean;
}

/** What the match request said about one file; absent when the user picks by hand. */
export type MatchState =
  | {kind: 'matched'}
  | {kind: 'ambiguous'; candidates: AttachTarget[]}
  | {kind: 'unmatched'};

export interface BatchEntry {
  id: string;
  file: File;
  target: AttachTarget | null;
  selected: boolean;
  match?: MatchState;
}

export type EntryFlag = 'existing-main' | 'shared-target';

export interface PlannedEntry extends BatchEntry {
  role: FileRole;
  flags: EntryFlag[];
}

export interface UploadItem {
  id: string;
  file: File;
  articleId: string;
  role: FileRole;
}

/** Picks `target` for one entry; it starts selected unless the target is taken or already has a MAIN. */
export function assignTarget(entries: BatchEntry[], id: string, target: AttachTarget | null): BatchEntry[] {
  return entries.map((entry) => {
    if (entry.id !== id) return entry;
    const taken =
      target !== null &&
      entries.some((other) => other.id !== id && other.selected && other.target?.articleId === target.articleId);
    return {...entry, target, selected: target !== null && !target.hasMain && !taken};
  });
}

const toTarget = (candidate: FileMatchResult['candidates'][number]): AttachTarget => ({
  articleId: candidate.article_id,
  title: candidate.title,
  hasMain: candidate.has_main,
});

/**
 * Folds the match results into the entries, by request index. A matched file
 * takes its report (through `assignTarget`, so a taken target or one with a
 * MAIN starts unselected); ties and misses stay empty for the user.
 */
export function applyMatches(entries: BatchEntry[], results: readonly FileMatchResult[]): BatchEntry[] {
  let next = entries;
  for (const result of results) {
    const current = next[result.index];
    if (!current) continue;
    if (result.status === 'matched' && result.candidates.length === 1) {
      next = assignTarget(next, current.id, toTarget(result.candidates[0]));
      next = next.map((entry) => (entry.id === current.id ? {...entry, match: {kind: 'matched'}} : entry));
    } else if (result.status === 'ambiguous') {
      next = next.map((entry) =>
        entry.id === current.id
          ? {...entry, match: {kind: 'ambiguous', candidates: result.candidates.map(toTarget)}}
          : entry,
      );
    } else {
      next = next.map((entry) => (entry.id === current.id ? {...entry, match: {kind: 'unmatched'}} : entry));
    }
  }
  return next;
}

export function setSelected(entries: BatchEntry[], id: string, selected: boolean): BatchEntry[] {
  return entries.map((entry) => (entry.id === id ? {...entry, selected} : entry));
}

export function planBatch(entries: BatchEntry[]): PlannedEntry[] {
  const mainTaken = new Set<string>();
  return entries.map((entry) => {
    const flags: EntryFlag[] = [];
    let role: FileRole = FILE_ROLES.SUPPLEMENT;
    const target = entry.target;
    if (target) {
      if (target.hasMain) flags.push('existing-main');
      if (entries.some((other) => other.id !== entry.id && other.target?.articleId === target.articleId)) {
        flags.push('shared-target');
      }
      if (entry.selected && !target.hasMain && !mainTaken.has(target.articleId)) {
        mainTaken.add(target.articleId);
        role = FILE_ROLES.MAIN;
      }
    }
    return {...entry, role, flags};
  });
}

export function toUploadItems(plan: PlannedEntry[]): UploadItem[] {
  return plan.flatMap((entry) =>
    entry.selected && entry.target
      ? [{id: entry.id, file: entry.file, articleId: entry.target.articleId, role: entry.role}]
      : [],
  );
}

/** `limit` lanes pull from one queue; the worker must not throw. */
export async function runPool<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await worker(items[next++]);
  };
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, lane));
}
