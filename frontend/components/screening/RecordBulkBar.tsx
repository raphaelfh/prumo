/** What stands over a list while rows are checked, and the CSV download it shares with the export of excluded reports. */
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {recordsToCsv} from '@/lib/screening/records';
import type {ScreeningRecordRow} from '@/services/screeningService';

export function downloadCsv(csv: string, filename: string) {
  const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Revoking synchronously can cancel the download in Safari and Firefox.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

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
