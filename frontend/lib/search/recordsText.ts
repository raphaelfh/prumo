import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';

/** "12,345 records", and whether that is about an earlier query. */
export function recordsText(count: number, earlier: boolean): string {
  const records =
    count === 1 ? t('strategy', 'recordsOne') : fill(t('strategy', 'recordsMany'), {n: count.toLocaleString('en-US')});
  return earlier ? `${records} · ${t('strategy', 'earlier')}` : records;
}
