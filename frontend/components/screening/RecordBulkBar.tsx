/** What stands over a list while rows are checked. */
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {downloadCsv} from '@/lib/download';
import {recordsToCsv} from '@/lib/screening/records';
import type {ScreeningRecordRow} from '@/services/screeningService';

/** "N selected" with Export selected (CSV). */
export function RecordBulkBar({rows, checkedIds}: {rows: ScreeningRecordRow[]; checkedIds: ReadonlySet<string>}) {
  const checkedRows = rows.filter((row) => checkedIds.has(row.article_id));
  return (
    <>
      <span className="text-[11px] font-medium tabular-nums text-foreground">
        {t('screening', 'selectedCount').replace('{{n}}', String(checkedRows.length))}
      </span>
      <Button size="xs" variant="ghost" onClick={() => downloadCsv(recordsToCsv(checkedRows), 'screening-records.csv')}>
        {t('screening', 'exportSelected')}
      </Button>
    </>
  );
}
