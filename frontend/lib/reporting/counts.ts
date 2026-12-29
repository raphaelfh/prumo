/** Counts as the report texts write them. */
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';

export const grouped = (n: number): string => n.toLocaleString('en-US');

export function answers(n: number): string {
  return n === 1 ? t('reporting', 'mAnswersOne') : fill(t('reporting', 'mAnswers'), {n: grouped(n)});
}
