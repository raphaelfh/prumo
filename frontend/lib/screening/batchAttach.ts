/**
 * Pure rules of the batch PDF attach dialog: which role a file uploads with,
 * which entries are flagged, and the bounded upload pool. A target that
 * already has a MAIN, or that another entry also names, is flagged and starts
 * unselected; a selected entry uploads as MAIN only when it is the first
 * selected one for a target without a MAIN, otherwise as SUPPLEMENT.
 */
import {FILE_ROLES, type FileRole} from '@/lib/file-constants';
import type {ScreeningRecordRow} from '@/services/screeningService';

import type {ReportMatch} from './reportMatch';

export const BATCH_CONCURRENCY = 3;
export const MAX_BATCH_FILES = 100;

export interface AttachTarget {
  articleId: string;
  title: string;
  hasMain: boolean;
}

export interface BatchEntry {
  id: string;
  file: File;
  target: AttachTarget | null;
  selected: boolean;
  /** What its name and its first page said; absent until it is read. */
  match?: ReportMatch;
}

type EntryFlag = 'existing-main' | 'shared-target';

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

export const targetOf = (row: Pick<ScreeningRecordRow, 'article_id' | 'title' | 'has_pdf'>): AttachTarget => ({
  articleId: row.article_id,
  title: row.title,
  hasMain: row.has_pdf,
});

/**
 * The files with what was found for each. A matched one takes its report (through `assignTarget`, so a report that is
 * taken or has a MAIN starts unselected). Those that wait for a choice by hand come first.
 */
export function applyMatches(
  entries: BatchEntry[],
  matches: ReadonlyMap<string, ReportMatch>,
  rows: readonly ScreeningRecordRow[],
): BatchEntry[] {
  let next: BatchEntry[] = entries.map((entry) => ({...entry, match: matches.get(entry.id)}));
  for (const {id, match} of next) {
    const row = match?.kind === 'matched' && rows.find((one) => one.article_id === match.articleId);
    if (row) next = assignTarget(next, id, targetOf(row));
  }
  return [...next.filter((entry) => entry.target === null), ...next.filter((entry) => entry.target !== null)];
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
