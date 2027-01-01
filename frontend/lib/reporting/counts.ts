/** Counts as the report texts write them. */
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';

export const grouped = (n: number): string => n.toLocaleString('en-US');

export function answers(n: number): string {
  return n === 1 ? t('reporting', 'mAnswersOne') : fill(t('reporting', 'mAnswers'), {n: grouped(n)});
}

export function reports(n: number): string {
  return n === 1 ? t('reporting', 'mReportsOne') : fill(t('reporting', 'mReports'), {n: grouped(n)});
}

/** "version 2", or "versions 1, 2 and 4". */
export function versionsText(versions: number[]): string {
  const last = versions[versions.length - 1];
  return versions.length === 1
    ? fill(t('reporting', 'mVersion'), {v: last})
    : fill(t('reporting', 'mVersions'), {list: versions.slice(0, -1).join(', '), last});
}
