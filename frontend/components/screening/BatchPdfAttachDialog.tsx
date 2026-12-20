/**
 * Attach several PDFs to full-text reports in one confirmed batch: pick files,
 * choose by hand the report each belongs to, review the flags (a target that
 * already has a main PDF, a target two files name), confirm, and read one
 * result per file. Failed files retry on their own. Nothing is uploaded until
 * "Attach N PDFs"; the dialog cannot close mid-upload.
 */
import {Loader2} from 'lucide-react';
import {useRef, useState, type ChangeEvent} from 'react';

import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useBatchAttach, type FileOutcome} from '@/hooks/screening/useBatchAttach';
import {t} from '@/lib/copy';
import {formatFileSize, validateFile} from '@/lib/file-validation';
import {
  assignTarget,
  MAX_BATCH_FILES,
  planBatch,
  setSelected,
  toUploadItems,
  type BatchEntry,
  type PlannedEntry,
  type UploadItem,
} from '@/lib/screening/batchAttach';
import type {ScreeningRecordRow} from '@/services/screeningService';

const CLEAR_VALUE = '__none__';

const isPdf = (file: File) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

function OutcomeText({outcome}: {outcome: FileOutcome | undefined}) {
  if (!outcome) return null;
  if (outcome.state === 'uploading') {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        {t('screening', 'batchStatusUploading')}
      </span>
    );
  }
  if (outcome.state === 'done') return <span>{t('screening', 'batchStatusDone')}</span>;
  return <span className="text-destructive">{outcome.message}</span>;
}

function EntryRow({
  entry,
  rows,
  outcome,
  locked,
  onTarget,
  onSelected,
}: {
  entry: PlannedEntry;
  rows: ScreeningRecordRow[];
  outcome: FileOutcome | undefined;
  locked: boolean;
  onTarget: (articleId: string | null) => void;
  onSelected: (selected: boolean) => void;
}) {
  const done = outcome?.state === 'done';
  const name = entry.file.name;
  return (
    <TableRow>
      <TableCell className="max-w-[16rem]">
        <p className="truncate text-[13px]">{name}</p>
        <p className="text-[11px] text-muted-foreground">{formatFileSize(entry.file.size)}</p>
      </TableCell>
      <TableCell>
        <Select
          value={entry.target?.articleId ?? CLEAR_VALUE}
          onValueChange={(value) => onTarget(value === CLEAR_VALUE ? null : value)}
          disabled={locked || done}
        >
          <SelectTrigger aria-label={t('screening', 'batchReportFor').replace('{{file}}', name)}>
            <SelectValue placeholder={t('screening', 'batchReportPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CLEAR_VALUE}>{t('screening', 'batchReportPlaceholder')}</SelectItem>
            {rows.map((row) => (
              <SelectItem key={row.article_id} value={row.article_id}>
                {row.title}
                {row.has_pdf && (
                  <span aria-hidden="true" className="ml-2 text-muted-foreground">
                    {t('screening', 'batchHasPdf')}
                  </span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {entry.flags.includes('existing-main') && (
          <p className="mt-1 text-[11px] text-muted-foreground">{t('screening', 'batchFlagExistingMain')}</p>
        )}
        {entry.flags.includes('shared-target') && (
          <p className="mt-1 text-[11px] text-muted-foreground">{t('screening', 'batchFlagShared')}</p>
        )}
      </TableCell>
      <TableCell>
        <Checkbox
          aria-label={t('screening', 'batchAttachFile').replace('{{file}}', name)}
          checked={entry.selected}
          disabled={locked || done || entry.target === null}
          onCheckedChange={(checked) => onSelected(checked === true)}
        />
      </TableCell>
      <TableCell className="text-[12px]">
        <OutcomeText outcome={outcome} />
      </TableCell>
    </TableRow>
  );
}

function BatchPdfAttachDialog({
  projectId,
  rows,
  open,
  onOpenChange,
}: {
  projectId: string;
  rows: ScreeningRecordRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const {outcomes, running, run, reset} = useBatchAttach(projectId);
  const [entries, setEntries] = useState<BatchEntry[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [tooMany, setTooMany] = useState(false);
  const [submitted, setSubmitted] = useState<UploadItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const plan = planBatch(entries);
  const items = toUploadItems(plan);
  const failed = submitted.filter((item) => outcomes[item.id]?.state === 'failed');
  const attempted = Object.keys(outcomes).length > 0;

  const close = (next: boolean) => {
    if (running) return;
    if (!next) {
      setEntries([]);
      setSkipped(0);
      setTooMany(false);
      setSubmitted([]);
      reset();
    }
    onOpenChange(next);
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (picked.length > MAX_BATCH_FILES) {
      setTooMany(true);
      setEntries([]);
      setSkipped(0);
      return;
    }
    const valid = picked.filter((file) => isPdf(file) && validateFile(file).valid);
    setTooMany(false);
    setSkipped(picked.length - valid.length);
    setEntries(valid.map((file) => ({id: crypto.randomUUID(), file, target: null, selected: false})));
  };

  const changeTarget = (id: string, articleId: string | null) => {
    const row = rows.find((candidate) => candidate.article_id === articleId);
    setEntries((prev) =>
      assignTarget(
        prev,
        id,
        row ? {articleId: row.article_id, title: row.title, hasMain: row.has_pdf} : null,
      ),
    );
  };

  const start = (batch: UploadItem[]) => {
    setSubmitted(batch);
    void run(batch);
  };

  const attachLabel =
    items.length === 1
      ? t('screening', 'batchAttachOne')
      : t('screening', 'batchAttachN').replace('{{n}}', String(items.length));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent size="lg" showCloseButton={!running}>
        <DialogHeader>
          <DialogTitle>{t('screening', 'batchAttachTitle')}</DialogTitle>
          <DialogDescription>{t('screening', 'batchAttachDescription')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <div>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept="application/pdf,.pdf"
              aria-label={t('screening', 'batchSelectPdfs')}
              className="sr-only"
              tabIndex={-1}
              onChange={onPick}
            />
            <Button variant="outline" size="sm" disabled={running} onClick={() => inputRef.current?.click()}>
              {t('screening', 'batchSelectPdfs')}
            </Button>
          </div>
          {tooMany && (
            <Alert variant="destructive">
              <AlertDescription>{t('screening', 'batchTooMany')}</AlertDescription>
            </Alert>
          )}
          {skipped > 0 && (
            <Alert>
              <AlertDescription>{t('screening', 'batchSkipped').replace('{{n}}', String(skipped))}</AlertDescription>
            </Alert>
          )}
          {plan.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('screening', 'batchColumnFile')}</TableHead>
                  <TableHead>{t('screening', 'batchColumnReport')}</TableHead>
                  <TableHead>{t('screening', 'batchColumnAttach')}</TableHead>
                  <TableHead>{t('screening', 'batchColumnResult')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {plan.map((entry) => (
                  <EntryRow
                    key={entry.id}
                    entry={entry}
                    rows={rows}
                    outcome={outcomes[entry.id]}
                    locked={running}
                    onTarget={(articleId) => changeTarget(entry.id, articleId)}
                    onSelected={(selected) => setEntries((prev) => setSelected(prev, entry.id, selected))}
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={running} onClick={() => close(false)}>
            {attempted ? t('screening', 'batchDone') : t('common', 'cancel')}
          </Button>
          {!running && failed.length > 0 && (
            <Button variant="outline" onClick={() => start(failed)}>
              {t('screening', 'batchRetryFailed').replace('{{n}}', String(failed.length))}
            </Button>
          )}
          <Button
            disabled={running || attempted || items.length === 0}
            aria-busy={running || undefined}
            onClick={() => start(items)}
          >
            {running && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {attachLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The full-text toolbar's trigger; the dialog is internal. */
export function BatchPdfAttachButton({projectId, rows}: {projectId: string; rows: ScreeningRecordRow[]}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        {t('screening', 'batchAttachOpen')}
      </Button>
      <BatchPdfAttachDialog projectId={projectId} rows={rows} open={open} onOpenChange={setOpen} />
    </>
  );
}
