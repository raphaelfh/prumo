/**
 * Import records from PubMed into the project: a file PubMed saved or pasted PMIDs,
 * checked locally, counted by a dry run, then imported. The started run is
 * tracked per project (`usePubmedImportRuns`); the project view's tracker
 * reloads the articles when it ends, and reopening this dialog shows it. The
 * import names its search (PubMed, today, unless changed), or goes to the one it
 * was opened for. Any project member may import. A RIS file picked here goes to
 * the RIS dialog.
 */
import {Loader2} from 'lucide-react';
import {useEffect, useEffectEvent, useId, useRef, useState, type ChangeEvent, type DragEvent} from 'react';

import {ImportFileProblem} from '@/components/articles/ImportFileProblem';
import {AppDialog} from '@/components/patterns/AppDialog';
import {ImportSearchFields} from '@/components/search/ImportSearchFields';
import {Button} from '@/components/ui/button';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {Textarea} from '@/components/ui/textarea';
import {
  isGone,
  usePubmedDryRun,
  useImportRun,
  useStartPubmedImport,
  useTrackedImportRunId,
} from '@/hooks/articles/usePubmedImport';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {formatCalendarDate} from '@/lib/format-date';
import {parsePmidText, readPmidFile, type PmidFileResult} from '@/lib/search/pmidInput';
import {
  emptySearchDraft,
  searchDraftProblem,
  toImportSearch,
  type GivenSearch,
  type SearchDraft,
} from '@/lib/search/sources';
import type {ImportRunRead} from '@/services/pubmedImportService';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';

type InputTab = 'file' | 'paste';

interface PubMedImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  projectId: string;
  /** Picked in the RIS dialog: it is read as this one opens. */
  file?: File | null;
  /** The search is given: no fields, a line names it. */
  forSearch?: GivenSearch;
  /** A RIS file was picked here. */
  onRisFile: (file: File) => void;
  onStarted?: () => void;
}

type InputError = Exclude<Extract<PmidFileResult, {ok: false}>, {error: 'format'}>;

function inputErrorMessage(result: InputError): string {
  switch (result.error) {
    case 'empty':
      return t('pubmedImport', 'errEmpty');
    case 'invalid':
      return t('pubmedImport', 'errInvalidPmids').replace('{{list}}', (result.invalid ?? []).join(', '));
    case 'too_many':
      return t('pubmedImport', 'errTooMany');
    case 'file_too_large':
      return t('articles', 'risTooLarge');
    case 'unreadable':
      return t('articles', 'risFileReadFailed');
  }
}

/** The server's 422 carries no offender list, so it gets its own, placeholder-free sentence. */
function importErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') {
    return t('pubmedImport', 'errPmidsRejected');
  }
  return screeningErrorMessage(error);
}

function fill(template: string, values: Record<string, number | string>): string {
  return Object.entries(values).reduce(
    // A function, so a `$` of a file's name is not read as a pattern.
    (text, [name, value]) => text.replace(`{{${name}}}`, () => String(value)),
    template,
  );
}

function Problem({children}: {children: string}) {
  return (
    <p role="alert" className="text-[13px] text-destructive">
      {children}
    </p>
  );
}

/** What is wrong with the list, for the place beside the buttons. */
function inputProblem(result: PmidFileResult | null) {
  if (!result || result.ok) return null;
  return result.error === 'format' ? <ImportFileProblem format={result.format} /> : inputErrorMessage(result);
}

/** What the list leaves out. */
function InputNote({result}: {result: PmidFileResult | null}) {
  if (!result?.ok || result.withoutPmid === 0) return null;
  return (
    <p role="status" className="text-[13px] text-foreground">
      {result.withoutPmid === 1
        ? t('pubmedImport', 'withoutPmidOne')
        : fill(t('pubmedImport', 'withoutPmid'), {n: result.withoutPmid})}
    </p>
  );
}

function FilePane({file, onFile}: {file: PickedFile | null; onFile: (file: File) => void}) {
  const inputId = useId();
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    // The same file picked again is a pick too.
    event.target.value = '';
    if (picked) onFile(picked);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const [dropped] = event.dataTransfer.files;
    if (dropped) onFile(dropped);
  };
  return (
    // The wrapper only receives the drop; the label and its input stay the keyboard path.
    <div role="presentation" className="flex flex-col gap-2" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <label
        htmlFor={inputId}
        // `relative`: the sr-only input inside is absolutely positioned; without
        // a positioned ancestor it adds phantom page scroll.
        className="relative flex min-h-24 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground hover:bg-muted/40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
      >
        {t('pubmedImport', 'importDropHint')}
        {file && <span className="max-w-full truncate text-foreground">{file.name}</span>}
        {/* No `accept`: a file that cannot be read gets a sentence, and a greyed one none. */}
        <input id={inputId} type="file" className="sr-only" onChange={onChange} />
      </label>
      {file && file.result === null ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          {t('articles', 'risReading')}
        </p>
      ) : (
        <InputNote result={file?.result ?? null} />
      )}
    </div>
  );
}

/** `result` is null while the file is being read. */
interface PickedFile {
  name: string;
  result: PmidFileResult | null;
}

function DryRunCounts({counts}: {counts: {received: number; already_in_project: number; new: number; duplicate_in_request: number}}) {
  return (
    <div className="flex flex-col gap-1 rounded-md bg-muted/40 px-3 py-2 text-[13px] text-foreground">
      <p>
        {counts.received === 1
          ? t('pubmedImport', 'dryRunReceivedOne')
          : fill(t('pubmedImport', 'dryRunReceived'), {n: counts.received})}
      </p>
      <p>{fill(t('pubmedImport', 'dryRunAlready'), {n: counts.already_in_project})}</p>
      <p>{fill(t('pubmedImport', 'dryRunNew'), {n: counts.new})}</p>
      {counts.new > 0 && <p className="text-muted-foreground">{t('pubmedImport', 'dryRunNewByDoi')}</p>}
      {counts.duplicate_in_request > 0 && (
        <p>{fill(t('pubmedImport', 'dryRunRepeated'), {n: counts.duplicate_in_request})}</p>
      )}
      {counts.new === 0 && <p className="text-muted-foreground">{t('pubmedImport', 'dryRunNothingNew')}</p>}
    </div>
  );
}

const FAILED_KEY = {
  NCBI_UNAVAILABLE: 'importFailedNcbi',
  // This dialog follows no register run: a text that names no service.
  REGISTER_UNAVAILABLE: 'importFailed',
  IMPORT_STALE: 'importFailedStale',
  IMPORT_TIME_LIMIT: 'importFailedTimeLimit',
} as const satisfies Record<NonNullable<ImportRunRead['error_code']>, string>;

function RunProgress({run, error, total, onStopFollowing}: {
  run: ImportRunRead | undefined;
  error: unknown;
  total: number;
  onStopFollowing: () => void;
}) {
  // A run that is gone is let go of by Close.
  if (isGone(error)) return <Problem>{t('pubmedImport', 'importRunNotFound')}</Problem>;
  if (error) {
    return (
      <div className="flex flex-col items-start gap-2">
        <Problem>{screeningErrorMessage(error)}</Problem>
        <Button variant="outline" size="sm" onClick={onStopFollowing}>
          {t('pubmedImport', 'importStopFollowing')}
        </Button>
      </div>
    );
  }
  if (run?.status === 'failed') {
    return <Problem>{t('pubmedImport', run.error_code ? FAILED_KEY[run.error_code] : 'importFailed')}</Problem>;
  }
  if (run?.status === 'completed') {
    return (
      <div role="status" className="flex flex-col gap-1 text-[13px]">
        <p className="font-medium text-foreground">
          {fill(t('pubmedImport', 'importDone'), {inserted: run.persisted, updated: run.updated})}
        </p>
        {run.unchanged > 0 && (
          <p className="text-muted-foreground">{fill(t('pubmedImport', 'importUnchanged'), {n: run.unchanged})}</p>
        )}
        {run.not_found > 0 && (
          <p className="text-muted-foreground">{fill(t('pubmedImport', 'importNotFound'), {n: run.not_found})}</p>
        )}
        {run.fetch_failed > 0 && (
          <p className="text-muted-foreground">{fill(t('pubmedImport', 'importFetchFailed'), {n: run.fetch_failed})}</p>
        )}
      </div>
    );
  }
  const done = run ? run.persisted + run.updated + run.unchanged + run.skipped + run.failed : 0;
  return (
    <p role="status" className="flex items-center gap-2 text-[13px] text-foreground">
      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
      {fill(t('pubmedImport', 'importRunning'), {done, total: run?.total_received ?? total})}
    </p>
  );
}

export function PubMedImportDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  projectId,
  file: handedFile = null,
  forSearch,
  onRisFile,
  onStarted,
}: PubMedImportDialogProps) {
  const [tab, setTab] = useState<InputTab>('file');
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<PickedFile | null>(null);
  // Counts picks: a read that ends after a later one is ignored.
  const readToken = useRef(0);
  // Dated the day the dialog opens: the page mounts it anew each time.
  const [draft, setDraft] = useState(() => emptySearchDraft('pubmed'));
  const searchProblemId = useId();

  const dryRun = usePubmedDryRun(projectId);
  const start = useStartPubmedImport(projectId);
  const runId = useTrackedImportRunId(projectId);
  const clearRun = usePubmedImportRuns((state) => state.clear);
  const run = useImportRun(projectId, runId);

  const parsed: PmidFileResult | null =
    tab === 'paste' ? (text === '' ? null : parsePmidText(text)) : (picked?.result ?? null);

  // Any edit to the list makes the counts and a failed start stale.
  const discardCheck = () => {
    dryRun.reset();
    start.reset();
  };
  const changeTab = (next: string) => {
    setTab(next === 'paste' ? 'paste' : 'file');
    discardCheck();
  };
  const changeText = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setText(event.target.value);
    discardCheck();
  };
  // The dry run does not depend on the search, so its counts stay.
  const changeSearch = (next: SearchDraft) => {
    setDraft(next);
    start.reset();
  };
  const searchProblem = forSearch ? null : searchDraftProblem(draft);
  const chooseFile = async (file: File) => {
    readToken.current += 1;
    const token = readToken.current;
    discardCheck();
    setPicked({name: file.name, result: null});
    const result = await readPmidFile(file);
    if (token !== readToken.current) return;
    if (!result.ok && result.error === 'format' && result.format === 'ris') onRisFile(file);
    else setPicked({name: file.name, result});
  };
  const readHanded = useEffectEvent((file: File) => void chooseFile(file));
  useEffect(() => {
    if (handedFile) queueMicrotask(() => readHanded(handedFile));
  }, [handedFile]);

  const status = run.data?.status;
  const inFlight = runId !== null && !isGone(run.error) && status !== 'completed' && status !== 'failed';
  const changeOpen = (next: boolean) => {
    // A run in flight keeps polling in the background; reopening shows it.
    if (!next && !inFlight) {
      setTab('file');
      setText('');
      setPicked(null);
      discardCheck();
      clearRun(projectId);
    }
    onOpenChange(next);
  };

  const stopFollowing = () => {
    discardCheck();
    clearRun(projectId);
  };

  const showRun = start.isPending || runId !== null;
  const counts = dryRun.data;
  const checkedPmids = dryRun.variables;

  let confirmLabel = t('pubmedImport', 'importCheck');
  let confirm: (() => void) | undefined = () => {
    if (parsed?.ok) dryRun.mutate(parsed.pmids);
  };
  let confirmDisabled = !parsed?.ok;
  let confirmDescribedBy: string | undefined;
  if (counts && checkedPmids) {
    confirmLabel =
      counts.distinct === 1
        ? t('pubmedImport', 'importConfirmOne')
        : fill(t('pubmedImport', 'importConfirm'), {n: counts.distinct});
    confirm = () =>
      start.mutate(
        {pmids: checkedPmids, search: forSearch ? forSearch.search : toImportSearch(draft)},
        {onSuccess: onStarted},
      );
    confirmDisabled = searchProblem !== null;
    if (searchProblem) confirmDescribedBy = searchProblemId;
  } else if (dryRun.isPending) {
    confirmLabel = t('pubmedImport', 'importChecking');
  }
  // A file handed over while an earlier import runs waits for it to end.
  const waiting = showRun && handedFile !== null && !start.isPending && start.data === undefined;
  if (waiting && !inFlight) {
    confirmLabel = t('pubmedImport', 'importNext');
    confirm = stopFollowing;
    confirmDisabled = false;
  } else if (showRun) confirm = undefined;

  const submitError = dryRun.isError ? dryRun.error : start.isError ? start.error : null;
  const problem = inputProblem(parsed) ?? (submitError && importErrorMessage(submitError));

  return (
    <AppDialog
      open={open}
      onOpenChange={changeOpen}
      onCloseAutoFocus={onCloseAutoFocus}
      title={t('pubmedImport', 'importTitle')}
      description={t('pubmedImport', 'importDescription')}
      confirmLabel={confirmLabel}
      onConfirm={confirm}
      confirmDisabled={confirmDisabled}
      confirmDescribedBy={confirmDescribedBy}
      isLoading={dryRun.isPending || start.isPending}
      error={showRun ? null : problem}
      cancelLabel={showRun ? t('pubmedImport', 'importClose') : undefined}
      footerNote={
        !showRun && confirmDescribedBy && (
          <p id={confirmDescribedBy} className="text-[13px] text-muted-foreground">
            {searchProblem}
          </p>
        )
      }
    >
      {showRun ? (
        <div className="flex flex-col gap-2">
          {waiting && (
            <p className="wrap-anywhere text-[13px] text-foreground">
              {fill(t('pubmedImport', 'importWaiting'), {name: handedFile.name})}
            </p>
          )}
          <RunProgress
            run={run.data}
            error={run.error}
            total={counts?.distinct ?? 0}
            onStopFollowing={stopFollowing}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Tabs value={tab} onValueChange={changeTab}>
            <TabsList>
              <TabsTrigger value="file">{t('pubmedImport', 'importTabFile')}</TabsTrigger>
              <TabsTrigger value="paste">{t('pubmedImport', 'importTabPaste')}</TabsTrigger>
            </TabsList>
            <TabsContent value="file">
              <FilePane file={picked} onFile={(file) => void chooseFile(file)} />
            </TabsContent>
            <TabsContent value="paste" className="flex flex-col gap-2">
              <Textarea
                aria-label={t('pubmedImport', 'importTabPaste')}
                placeholder={t('pubmedImport', 'importPastePlaceholder')}
                value={text}
                onChange={changeText}
                rows={6}
                className="font-mono"
              />
              <InputNote result={parsed} />
            </TabsContent>
          </Tabs>
          {counts && <DryRunCounts counts={counts} />}
          {forSearch ? (
            <p className="wrap-anywhere text-[13px] text-foreground">
              {fill(t('search', 'forSearch'), {
                source: forSearch.name,
                date: formatCalendarDate(forSearch.searchedOn),
              })}
            </p>
          ) : (
            <ImportSearchFields value={draft} onChange={changeSearch} />
          )}
        </div>
      )}
    </AppDialog>
  );
}
