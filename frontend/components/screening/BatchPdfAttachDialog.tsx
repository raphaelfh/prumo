/**
 * Attach several PDFs to full-text reports in one confirmed batch: pick files, see the report proposed for each and
 * what it was matched by, choose the rest by hand, review the flags (a target that already has a main PDF, a target
 * two files name), confirm, and read one result per file. Failed files retry on their own. The files are read in the
 * browser and nothing is uploaded until "Add N PDFs"; the dialog cannot close mid-upload.
 */
import {Loader2} from 'lucide-react';
import {useRef, useState, type ChangeEvent} from 'react';

import {RefusedFiles} from '@/components/patterns/RefusedFiles';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogError,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {useBatchAttach, type FileOutcome} from '@/hooks/screening/useBatchAttach';
import {t} from '@/lib/copy';
import {formatFileSize, validateFile} from '@/lib/file-validation';
import {readFirstPage} from '@/lib/pdfFirstPage';
import {pdfProblemText} from '@/lib/pdfProblem';
import type {RefusedFile} from '@/lib/refusedFile';
import {
  applyMatches,
  assignTarget,
  MAX_BATCH_FILES,
  planBatch,
  setSelected,
  targetOf,
  toUploadItems,
  type BatchEntry,
  type PlannedEntry,
  type UploadItem,
} from '@/lib/screening/batchAttach';
import {matchReport, type MatchReason, type ReportMatch} from '@/lib/screening/reportMatch';
import type {ScreeningRecordRow} from '@/services/screeningService';

import {ReportPicker} from './ReportPicker';

const MATCHED_BY = {
  doiStored: 'batchDoiStored',
  pmidStored: 'batchPmidStored',
  doiName: 'batchDoiName',
  pmidName: 'batchPmidName',
  doiPage: 'batchDoiPage',
  pmidPage: 'batchPmidPage',
  titlePage: 'batchTitlePage',
  titleName: 'batchTitleName',
} as const satisfies Record<MatchReason, string>;

const isPdf = (file: File) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

/** What the files said, once all are read. */
function foundText(entries: BatchEntry[]): string {
  const matched = entries.filter((entry) => entry.match?.kind === 'matched').length;
  if (matched === entries.length) return t('screening', 'batchAllMatched');
  if (matched === 0) return t('screening', 'batchNoneMatched');
  return t('screening', 'batchSomeMatched')
    .replace('{{n}}', String(matched))
    .replace('{{total}}', String(entries.length));
}

/** Why this report, or what there is to choose; nothing once another one was chosen by hand. */
function matchText({match, target}: BatchEntry): string | null {
  if (match?.kind === 'matched') {
    return target?.articleId === match.articleId ? t('screening', MATCHED_BY[match.why]) : null;
  }
  if (!match || target) return null;
  return match.kind === 'ambiguous'
    ? t('screening', 'batchAmbiguous').replace('{{n}}', String(match.articleIds.length))
    : t('screening', 'batchUnmatched');
}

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
  const isFixed = locked || outcome?.state === 'done';
  const name = entry.file.name;
  const notes = [
    matchText(entry),
    entry.flags.includes('existing-main') && t('screening', 'batchFlagExistingMain'),
    entry.flags.includes('shared-target') && t('screening', 'batchFlagShared'),
  ].filter((note) => note !== null && note !== false);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 py-3 @[36rem]/files:grid-cols-[auto_minmax(0,2fr)_minmax(0,3fr)]">
      <Checkbox
        className="mt-0.5"
        aria-label={t('screening', 'batchAttachFile').replace('{{file}}', name)}
        checked={entry.selected}
        disabled={isFixed || entry.target === null}
        onCheckedChange={(checked) => onSelected(checked === true)}
      />
      <div className="text-[12px]">
        <p className="text-[13px] wrap-anywhere">{name}</p>
        <p className="text-muted-foreground">{formatFileSize(entry.file.size)}</p>
        <OutcomeText outcome={outcome} />
      </div>
      <div className="col-start-2 @[36rem]/files:col-start-3">
        <ReportPicker
          label={t('screening', 'batchReportFor').replace('{{file}}', name)}
          rows={rows}
          mayFit={entry.match?.kind === 'ambiguous' ? entry.match.articleIds : []}
          value={entry.target?.articleId ?? null}
          disabled={isFixed}
          onChange={onTarget}
        />
        {notes.map((note) => (
          <p key={note} className="mt-1 text-[12px] text-muted-foreground">
            {note}
          </p>
        ))}
      </div>
    </li>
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
  const [entries, setEntries] = useState<BatchEntry[]>([]);
  /** The number of the file being read. */
  const [reading, setReading] = useState<number | null>(null);
  const pickRun = useRef(0);
  const [refused, setRefused] = useState<RefusedFile[]>([]);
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
      pickRun.current += 1;
      setReading(null);
      setEntries([]);
      setRefused([]);
      setTooMany(false);
      setSubmitted([]);
      reset();
    }
    onOpenChange(next);
  };

  const proposeReports = async (picked: BatchEntry[]) => {
    const token = ++pickRun.current;
    const matches = new Map<string, ReportMatch>();
    const unopened: RefusedFile[] = [];
    for (const {id, file} of picked) {
      setReading(matches.size + unopened.length + 1);
      const page = await readFirstPage(file);
      if (token !== pickRun.current) return;
      if (page.problem) unopened.push({name: file.name, why: pdfProblemText(page.problem)});
      else matches.set(id, matchReport(file.name, page, rows));
    }
    setRefused((before) => [...before, ...unopened]);
    setEntries(applyMatches(picked.filter(({id}) => matches.has(id)), matches, rows));
    setReading(null);
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (picked.length > MAX_BATCH_FILES) {
      setTooMany(true);
      setEntries([]);
      setRefused([]);
      return;
    }
    const reasons = picked.map((file) => (isPdf(file) ? validateFile(file).error : pdfProblemText('notPdf')));
    const valid = picked.filter((_, i) => !reasons[i]);
    setTooMany(false);
    setRefused(picked.flatMap(({name}, i) => (reasons[i] ? [{name, why: reasons[i]}] : [])));
    const next = valid.map((file) => ({id: crypto.randomUUID(), file, target: null, selected: false}));
    setEntries(next);
    if (next.length > 0) void proposeReports(next);
  };

  const changeTarget = (id: string, articleId: string | null) => {
    const row = rows.find((one) => one.article_id === articleId);
    setEntries((prev) => assignTarget(prev, id, row ? targetOf(row) : null));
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
              disabled={running || reading !== null}
              onClick={() => inputRef.current?.click()}
            >
              {t('screening', 'batchSelectPdfs')}
            </Button>
          </div>
          <p role="status" className="inline-flex items-center gap-2 text-[13px] text-muted-foreground empty:hidden">
            {reading !== null && (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                {t('screening', 'batchReading')
                  .replace('{{n}}', String(reading))
                  .replace('{{total}}', String(entries.length))}
              </>
            )}
            {reading === null && entries.length > 0 && foundText(entries)}
          </p>
          {reading === null && plan.length > 0 && (
            <div className="@container/files">
              <ul className="divide-y divide-border/40">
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
              </ul>
            </div>
          )}
        </DialogBody>
        {tooMany && <DialogError>{t('screening', 'batchTooMany')}</DialogError>}
        {batchError && <DialogError>{batchError}</DialogError>}
        <RefusedFiles files={refused} />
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
            disabled={running || reading !== null || attempted || items.length === 0}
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
