/** What stands over a list while rows are checked. */
import {SameArticleButton} from '@/components/screening/duplicates/SameArticleButton';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {downloadCsv} from '@/lib/download';
import {recordsToCsv} from '@/lib/screening/records';
import type {ScreeningRecordRow} from '@/services/screeningService';

interface RecordBulkBarProps {
  rows: ScreeningRecordRow[];
  checkedIds: ReadonlySet<string>;
  /** Only a manager says which articles are the same one. */
  canCompare: boolean;
}

/** "N selected" with These are the same article and Export selected (CSV). */
export function RecordBulkBar({rows, checkedIds, canCompare}: RecordBulkBarProps) {
  const checkedRows = rows.filter((row) => checkedIds.has(row.article_id));
  return (
    <>
      <span className="text-[11px] font-medium tabular-nums text-foreground">
        {t('screening', 'selectedCount').replace('{{n}}', String(checkedRows.length))}
      </span>
      {canCompare && <SameArticleButton articleIds={checkedRows.map((row) => row.article_id)} size="xs" />}
      <Button size="xs" variant="ghost" onClick={() => downloadCsv(recordsToCsv(checkedRows), 'screening-records.csv')}>
        {t('screening', 'exportSelected')}
      </Button>
    </>
  );
}
