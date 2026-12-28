/**
 * Attach several PDFs to full-text reports in one confirmed batch: pick files,
 * see the report proposed for each from the DOI or PMID in its metadata, fix
 * ties and misses by hand, review the flags (a target that already has a main
 * PDF, a target two files name), confirm, and read one result per file. Failed files retry on their own. Nothing is uploaded until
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
import {useMatchArticleFiles} from '@/hooks/screening/useMatchArticleFiles';
import {t} from '@/lib/copy';
import {formatFileSize, validateFile} from '@/lib/file-validation';
import {readPdfIdentifiers} from '@/lib/pdfIdentifiers';
import {
  applyMatches,
  assignTarget,
  MAX_BATCH_FILES,
  planBatch,
  setSelected,
  toUploadItems,
  type AttachTarget,
  type BatchEntry,
  type PlannedEntry,
  type UploadItem,
} from '@/lib/screening/batchAttach';
import type {MatchFilesRequest} from '@/services/articleFileMatchService';
import type {ScreeningRecordRow} from '@/services/screeningService';

const CLEAR_VALUE = '__none__';

const isPdf = (file: File) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

const fromRows = (rows: ScreeningRecordRow[]): TargetOption[] =>
  rows.map((row) => ({articleId: row.article_id, title: row.title, hasPdf: row.has_pdf}));

/** A tie offers only its own candidates; every other entry offers every full-text report. */
const optionsFor = (entry: BatchEntry, rows: ScreeningRecordRow[]): TargetOption[] =>
  entry.match?.kind === 'ambiguous'
    ? entry.match.candidates.map((c) => ({articleId: c.articleId, title: c.title, hasPdf: c.hasMain}))
    : fromRows(rows);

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
  if (outcome.state === 'done') {
    return outcome.parseQueued ? (
      <span>{t('screening', 'batchStatusDone')}</span>
    ) : (
      <span className="text-warning">{t('screening', 'batchStatusDoneNotParsed')}</span>
    );
  }
  return <span className="text-destructive">{outcome.message}</span>;
}

interface TargetOption {
  articleId: string;
  title: string;
  hasPdf: boolean;
}

function EntryRow({
  entry,
  options,
  outcome,
  locked,
  onTarget,
  onSelected,
}: {
  entry: PlannedEntry;
  options: TargetOption[];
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
            {options.map((option) => (
              <SelectItem key={option.articleId} value={option.articleId}>
                {option.title}
                {option.hasPdf && (
                  <span aria-hidden="true" className="ml-2 text-muted-foreground">
                    {t('screening', 'batchHasPdf')}
                  </span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {entry.target === null && entry.match?.kind === 'ambiguous' && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t('screening', 'batchAmbiguous').replace('{{n}}', String(entry.match.candidates.length))}
          </p>
        )}
        {entry.target === null && entry.match?.kind === 'unmatched' && (
          <p className="mt-1 text-[11px] text-muted-foreground">{t('screening', 'batchUnmatched')}</p>
        )}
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
  onCloseAutoFocus,
}: {
  projectId: string;
  rows: ScreeningRecordRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const {outcomes, running, batchError, run, reset} = useBatchAttach(projectId);
  const match = useMatchArticleFiles(projectId);
  const [entries, setEntries] = useState<BatchEntry[]>([]);
  const [matching, setMatching] = useState(false);
  const [byHand, setByHand] = useState(false);
  const pickRun = useRef(0);
  const [skipped, setSkipped] = useState(0);
  const [tooMany, setTooMany] = useState(false);
  const [submitted, setSubmitted] = useState<UploadItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const matchFailed = match.isError && !matching && !byHand;
  const plan = planBatch(entries);
  const items = toUploadItems(plan);
  const failed = submitted.filter((item) => outcomes[item.id]?.state === 'failed');
  const attempted = Object.keys(outcomes).length > 0;

  const close = (next: boolean) => {
    if (running) return;
    if (!next) {
      pickRun.current += 1;
      match.reset();
      setMatching(false);
      setByHand(false);
      setEntries([]);
      setSkipped(0);
      setTooMany(false);
      setSubmitted([]);
      reset();
    }
    onOpenChange(next);
  };

  /** Reads each file's identifiers once, then asks the server for one proposal per file. */
  const proposeReports = async (picked: BatchEntry[]) => {
    const token = ++pickRun.current;
    setMatching(true);
    const files: MatchFilesRequest['files'] = [];
    for (const entry of picked) {
      const {doi, pmid} = await readPdfIdentifiers(entry.file);
      files.push({filename: entry.file.name, ...(doi ? {doi} : {}), ...(pmid ? {pmid} : {})});
    }
    if (token !== pickRun.current) return;
    submitMatch({files}, token);
  };

  const submitMatch = (request: MatchFilesRequest, token: number) => {
    setMatching(true);
    match.mutate(request, {
      onSuccess: ({results}) => {
        if (token !== pickRun.current) return;
        setEntries((prev) => applyMatches(prev, results));
        setMatching(false);
      },
      onError: () => {
        if (token === pickRun.current) setMatching(false);
      },
    });
  };

  const retryMatch = () => {
    if (match.variables) submitMatch(match.variables, pickRun.current);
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
    const next = valid.map((file) => ({id: crypto.randomUUID(), file, target: null, selected: false}));
    setEntries(next);
    match.reset();
    setByHand(false);
    if (next.length > 0) void proposeReports(next);
  };

  const changeTarget = (id: string, articleId: string | null) => {
    setEntries((prev) => {
      const current = prev.find((entry) => entry.id === id);
      const options = current ? optionsFor(current, rows) : [];
      const option = options.find((candidate) => candidate.articleId === articleId);
      const target: AttachTarget | null = option
        ? {articleId: option.articleId, title: option.title, hasMain: option.hasPdf}
        : null;
      return assignTarget(prev, id, target);
    });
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
      <DialogContent size="lg" showCloseButton={!running} onCloseAutoFocus={onCloseAutoFocus}>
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
            <Button
              variant="outline"
              size="sm"
              disabled={running || matching}
              onClick={() => inputRef.current?.click()}
            >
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
              <AlertDescription>
                {skipped === 1
                  ? t('screening', 'batchSkippedOne')
                  : t('screening', 'batchSkipped').replace('{{n}}', String(skipped))}
              </AlertDescription>
            </Alert>
          )}
          {batchError && (
            <Alert variant="destructive">
              <AlertDescription>{batchError}</AlertDescription>
            </Alert>
          )}
          {matching && (
            <p role="status" className="inline-flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {t('screening', 'batchMatching').replace('{{n}}', String(entries.length))}
            </p>
          )}
          {matchFailed && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col gap-2">
                <span>
                  {t('screening', 'batchMatchError')}
                  {match.error.message ? `: ${match.error.message}` : ''}
                </span>
                <span className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={retryMatch}>
                    {t('screening', 'batchRetryMatch')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setByHand(true)}>
                    {t('screening', 'batchPickByHand')}
                  </Button>
                </span>
              </AlertDescription>
            </Alert>
          )}
          {!matching && !matchFailed && plan.length > 0 && (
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
                    options={optionsFor(entry, rows)}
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
            disabled={running || matching || matchFailed || attempted || items.length === 0}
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
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button ref={buttonRef} variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        {t('screening', 'batchAttachOpen')}
      </Button>
      <BatchPdfAttachDialog
        projectId={projectId}
        rows={rows}
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          buttonRef.current?.focus();
        }}
      />
    </>
  );
}
