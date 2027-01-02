/**
 * RIS import dialog: parses the file in the browser, previews the records, asks
 * which search found them (unless the project has the file under one already; nothing is
 * preset when the file does not say it, since the source is a figure of the paper),
 * sends them in batches to the typed import endpoint and shows what happened
 * (progress, created, fields left out, copies, refused records, unread lines),
 * with a way to go on after a failed batch and on to Screening. A PubMed file
 * picked here goes to the PubMed dialog.
 */

import {useEffect, useEffectEvent, useRef, useState, type DragEvent} from 'react';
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
import {Button} from '@/components/ui/button';
import {Progress} from '@/components/ui/progress';
import {ScrollArea} from '@/components/ui/scroll-area';
import {FileText, Loader2, Upload} from 'lucide-react';
import {mapRisRecordToArticle} from '@/lib/risParser';
import {GuardedLink} from '@/components/layout/GuardedLink';
import {ImportFileProblem} from '@/components/articles/ImportFileProblem';
import {ConfirmAction} from '@/components/patterns/ConfirmAction';
import {FileSeenNotice} from '@/components/search/FileSeenNotice';
import {ImportSearchFields} from '@/components/search/ImportSearchFields';
import {useImportRis} from '@/hooks/articles/useImportRis';
import {useRisFileSeen} from '@/hooks/articles/useRisFileSeen';
import {bvsDatabaseCounts, guessSource} from '@/lib/search/guessSource';
import type {FileFormat} from '@/lib/search/referenceFile';
import {
    emptySearchDraft,
    isSearchDraftReady,
    searchDraftProblem,
    searchSourceLabel,
    toImportSearch,
    type GivenSearch,
    type ImportSearch,
    type SearchDraft,
} from '@/lib/search/sources';
import {readRisFile, type RisFile, type RisImportProgress} from '@/services/articleImportService';
import {formatCalendarDate} from '@/lib/format-date';
import {cn} from '@/lib/utils';
import {ApiError} from '@/integrations/api/client';
import {t, tn} from '@/lib/copy';

/** Rows a list shows before it says how many more there are. */
const MAX_LIST_ROWS = 200;

const FAILURE_REASON_KEY = {
    MISSING_TITLE: 'risReasonMissingTitle',
    FIELD_TOO_LONG: 'risReasonFieldTooLong',
    INSERT_FAILED: 'risReasonInsertFailed',
    RECORD_TOO_LARGE: 'risReasonRecordTooLarge',
} as const;

/** A person's name for each bounded field of a record: the server leaves it out, or refuses the record. */
const FIELD_NAME_KEY = {
    title: 'risFieldTitle',
    abstract: 'risFieldAbstract',
    language: 'risFieldLanguage',
    journal_title: 'risFieldJournal',
    journal_issn: 'risFieldIssn',
    journal_publisher: 'risFieldPublisher',
    volume: 'risFieldVolume',
    issue: 'risFieldIssue',
    pages: 'risFieldPages',
    article_type: 'risFieldType',
    doi: 'risFieldDoi',
    pmid: 'risFieldPmid',
    url_landing: 'risFieldLink',
    url_pdf: 'risFieldPdfLink',
    keywords: 'risFieldKeywords',
    authors: 'risFieldAuthors',
    ris_fields: 'risFieldRaw',
} as const;

/** The raw tags repeat the parsed values, so they are named only when nothing else is. */
function fieldNames(fields: string[]): string {
    const parsed = fields.filter((field) => field !== 'ris_fields');
    return (parsed.length > 0 ? parsed : fields)
        .map((field) => {
            const key = (FIELD_NAME_KEY as Partial<Record<string, (typeof FIELD_NAME_KEY)[keyof typeof FIELD_NAME_KEY]>>)[field];
            // A field this client does not know yet keeps the server's name.
            return key ? t('articles', key) : field;
        })
        .join(', ');
}

/** A 4xx says the server refused the batch; any other failure may hide a write. */
const wasRefused = (error: Error | null) =>
    error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;

/** Only a dragged file is ours to take: the browser would open it and leave the page. */
const carriesFiles = (e: {dataTransfer: DataTransfer | null}) => e.dataTransfer?.types.includes('Files') === true;

const fill = (template: string, values: Record<string, string | number>) =>
    template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key] ?? ''));

const count = (n: number) => n.toLocaleString('en-US');

/** Whether the search kept has the source and the date that were sent. */
const isSameSearch = (sent: ImportSearch | null, joined: NonNullable<RisImportProgress['search']>) =>
    sent?.source === joined.source &&
    (sent.source_label ?? null) === joined.source_label &&
    sent.searched_on === joined.searched_on;

/** Databases a mixed file names before it counts the rest. */
const NAMED_DATABASES = 3;

/** What to say of a BVS file that mixes databases. */
function mixedNote(databases: {name: string; count: number}[]): string {
    const named = databases.slice(0, NAMED_DATABASES).map((d) => `${d.name} ${count(d.count)}`).join(', ');
    const rest = databases.slice(NAMED_DATABASES);
    const records = rest.reduce((sum, d) => sum + d.count, 0);
    const list = rest.length === 0
        ? named
        : fill(t('articles', records === 1 ? 'risMixedMoreOneRecord' : 'risMixedMore'), {
            named,
            n: count(rest.length),
            records: count(records),
        });
    const advice = databases.some((d) => d.name === 'LILACS') ? 'risMixedAdviceLilacs' : 'risMixedAdvice';
    return `${fill(t('articles', 'risMixedDatabases'), {databases: list})} ${t('articles', advice)}`;
}

function CappedList({rows}: {rows: string[]}) {
    return (
        <div className="max-h-60 min-w-0 overflow-y-auto break-words rounded-md border border-border/40 p-3">
            <ul className="space-y-1 list-none">
                {rows.slice(0, MAX_LIST_ROWS).map((row, i) => (
                    <li key={i}>{row}</li>
                ))}
            </ul>
            {rows.length > MAX_LIST_ROWS && (
                <p className="mt-1 text-muted-foreground">
                    {fill(t('articles', 'risMoreRows'), {n: count(rows.length - MAX_LIST_ROWS)})}
                </p>
            )}
        </div>
    );
}

interface RISImportDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId: string;
    onImportComplete?: () => void;
    /** Picked in the PubMed dialog: it is read as it arrives. */
    file?: File | null;
    /** A PubMed file was picked here. */
    onPubmedFile: (file: File) => void;
    /** The search is given: no fields, a line names it. */
    forSearch?: GivenSearch;
    /** As soon as an answer names the search, also when the file stopped after it. */
    onSearch?: (search: NonNullable<RisImportProgress['search']>) => void;
    /** The import stopped and no answer has named a search, so one may have been saved. */
    onAnswerLost?: () => void;
    /** Where the focus goes on close, when what opened the dialog is gone. */
    onCloseAutoFocus?: (event: Event) => void;
}

export function RISImportDialog({
                                    open,
                                    onOpenChange,
                                    projectId,
                                    onImportComplete,
                                    file: handedFile = null,
                                    onPubmedFile,
                                    forSearch,
                                    onSearch,
                                    onAnswerLost,
                                    onCloseAutoFocus,
                                }: RISImportDialogProps) {
    const [risFile, setRisFile] = useState<RisFile | null>(null);
    const records = risFile?.records ?? [];
    // Counted once, when the file is read: it goes over every record.
    const [databases, setDatabases] = useState<ReturnType<typeof bvsDatabaseCounts>>([]);
    const [fileName, setFileName] = useState<string | null>(null);
    const [reading, setReading] = useState(false);
    // Counts picks and closes: a read that ends after a later one is ignored.
    const readToken = useRef(0);
    const {importFile, progress} = useImportRis(projectId);
    const importing = importFile.isPending;
    const [error, setError] = useState<string | null>(null);
    // The picked file when no reference was found in it: its format says why.
    const [withoutRecords, setWithoutRecords] = useState<FileFormat | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const [draft, setDraft] = useState<SearchDraft>(() => emptySearchDraft());
    // The draft the last import was started with (null when its file already had a
    // search), and whether an attempt before that one may have saved a search.
    const [sent, setSent] = useState<{sha256: string; draft: SearchDraft | null; mayBeSaved: boolean} | null>(null);

    // A file dropped beside the dialog must not make the browser open it. The
    // dialog's own handlers run first and have already taken theirs.
    useEffect(() => {
        if (!open) return;
        const refuse = (e: globalThis.DragEvent) => {
            if (e.defaultPrevented || !carriesFiles(e)) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
        };
        window.addEventListener('dragover', refuse);
        window.addEventListener('drop', refuse);
        return () => {
            window.removeEventListener('dragover', refuse);
            window.removeEventListener('drop', refuse);
        };
    }, [open]);

    // The last answer belongs to one file: another one shows nothing of it.
    const answer = importFile.data;
    const outcome = answer && risFile && answer.progress.sha256 === risFile.sha256 ? answer : undefined;
    const stopped = outcome?.error ? outcome : null;
    const finished = outcome !== undefined && !outcome.error;

    const seen = useRisFileSeen(projectId, risFile && records.length > 0 ? risFile.sha256 : null);
    // Once the import has started, a new answer of the check is about that import.
    const started = sent !== null && sent.sha256 === risFile?.sha256 ? sent : null;
    const hasSearch = started ? started.draft === null : Boolean(seen?.search);
    const asksSearch = !forSearch && records.length > 0 && !finished && !hasSearch;
    // A stopped import keeps its search, which may be saved: it can be corrected only
    // while the server has refused every attempt.
    const mayBeSaved =
        stopped !== null &&
        (stopped.progress.syncRunId !== null || !wasRefused(stopped.error) || started?.mayBeSaved === true);
    const searchLocked = importing || mayBeSaved;
    const searchProblem = asksSearch ? searchDraftProblem(draft) : null;
    // A new given search may be saved by an attempt whose answer was lost, this one or one before a
    // refusal: another file would make a second one.
    const otherFileOfLost =
        forSearch !== undefined && !forSearch.search.id && risFile !== null &&
        answer?.error != null && !answer.progress.search &&
        (!wasRefused(answer.error) || sent?.mayBeSaved === true) &&
        answer.progress.sha256 !== risFile.sha256;
    /** Whether the file is in another search than the given one, so the given one did not take it. */
    const isElsewhere = (progressNow: RisImportProgress) => {
        if (!forSearch || !progressNow.search) return false;
        const {id} = forSearch.search;
        return id ? progressNow.search.id !== id : progressNow.searchExisted;
    };

    const [asksToClose, setAsksToClose] = useState(false);

    const reset = () => {
        readToken.current += 1;
        setRisFile(null);
        setDatabases([]);
        setFileName(null);
        setReading(false);
        setError(null);
        setWithoutRecords(null);
        setDragOver(false);
        // A stopped run is kept, so its file can go on; a finished one starts over.
        if (importFile.data && !importFile.data.error) {
            importFile.reset();
            setSent(null);
        }
    };

    const loadFile = async (file: File) => {
        const kept = importFile.data?.error ? sent : null;
        reset();
        const token = readToken.current;
        setFileName(file.name);
        setReading(true);
        const read = await readRisFile(file);
        if (token !== readToken.current) return;
        setReading(false);
        if (!read.ok) {
            setError(read.error.message);
        } else if (read.data.format === 'pubmed') {
            reset();
            onPubmedFile(file);
        } else {
            // A file with no record is kept too: it shows the lines that could not be read.
            setRisFile(read.data);
            setDatabases(bvsDatabaseCounts(read.data.records));
            const keptDraft = kept?.sha256 === read.data.sha256 ? kept.draft : null;
            setDraft(keptDraft ?? emptySearchDraft(guessSource(read.data.records) ?? undefined));
            if (read.data.records.length === 0) setWithoutRecords(read.data.format);
        }
    };
    const readHanded = useEffectEvent((file: File) => void loadFile(file));
    useEffect(() => {
        if (handedFile) queueMicrotask(() => readHanded(handedFile));
    }, [handedFile]);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void loadFile(file);
    };

    const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = importing ? 'none' : 'copy';
        setDragOver(!importing);
    };

    // Crossing from one child to another also "leaves": only leaving the dialog counts.
    const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
    };

    const handleDrop = (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file && !importing) void loadFile(file);
    };

    const runImport = (from: RisImportProgress | null) => {
        if (!risFile) return;
        const typed = forSearch || hasSearch ? null : draft;
        const search = forSearch ? forSearch.search : typed && toImportSearch(typed);
        const taken = importFile.mutate({file: risFile, from, search}, {
            onSuccess: (o) => {
                if (o.progress.created > 0) onImportComplete?.();
                const named = o.progress.search;
                if (named && !isElsewhere(o.progress)) onSearch?.(named);
                if (!named && o.error && !wasRefused(o.error)) onAnswerLost?.();
            },
        });
        // A second press in the same tick is not taken: it says nothing of what was sent.
        if (taken) setSent({sha256: risFile.sha256, draft: typed, mayBeSaved});
    };

    const handleOpenChange = (next: boolean) => {
        if (!next && importing) return;
        // Nothing is lost by closing a stopped import: its progress is kept.
        if (!next && records.length > 0 && !finished && !stopped) {
            setAsksToClose(true);
            return;
        }
        if (!next) reset();
        onOpenChange(next);
    };

    const running = importing && progress?.sha256 === risFile?.sha256 ? progress : null;
    const summary = outcome?.progress ?? running;
    const refused = summary?.refused ?? [];
    const joined = summary?.search;
    const sentSearch = started?.draft ? toImportSearch(started.draft) : null;
    // Said of a search that was there already, when it did not take all that was sent.
    const sentText = forSearch ? forSearch.search.query_text : sentSearch?.query_text;
    const toldJoined =
        summary && joined && (forSearch
            ? isElsewhere(summary)
            : summary.searchExisted && started?.draft && (!isSameSearch(sentSearch, joined) || sentText));
    // Copies add no article, but the search now stands for them: without a word it reads as if nothing was done.
    const sourceRecorded =
        finished && summary && joined && summary.skipped > 0 &&
        (forSearch ? !isElsewhere(summary) : !summary.searchExisted)
            ? searchSourceLabel(joined.source, joined.source_label)
            : null;
    const failedRows = refused.map((f) =>
        fill(t('articles', 'risFailedRow'), {
            line: f.line,
            title: f.title || t('articles', 'risNoTitle'),
            reason: fill(t('articles', FAILURE_REASON_KEY[f.reason]), {fields: fieldNames(f.fields)}),
        }),
    );
    const unreadRows = (risFile?.unreadLines ?? []).map(({line, text}) =>
        fill(t('articles', 'risUnreadLine'), {line, text}),
    );

    const stoppedKey = wasRefused(stopped?.error ?? null) ? 'risStopped' : 'risStoppedUnknown';
    const stoppedMessage = stopped && fill(t('articles', stoppedKey), {
        batch: count(stopped.progress.batchesDone + 1),
        batches: count(stopped.progress.batches),
        message: stopped.error?.message ?? '',
        n: count(stopped.progress.created + stopped.progress.skipped),
    });
    const alert = error ?? stoppedMessage;

    const done = progress?.done ?? 0;
    const total = progress?.total ?? records.length;
    const progressText = fill(t('articles', 'risProgress'), {done: count(done), total: count(total)});

    const previewTitles = records.slice(0, 10).map((r, i) => {
        const title = mapRisRecordToArticle(r).title || t('articles', 'risNoTitle');
        return `${i + 1}. ${title.length > 60 ? title.slice(0, 60) + '…' : title}`;
    });

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                size="md"
                keepsText
                onCloseAutoFocus={onCloseAutoFocus}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
            >
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <FileText className="h-5 w-5"/>
                        {t('articles', 'risTitle')}
                    </DialogTitle>
                    <DialogDescription>
                        {t('articles', 'risDesc')}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4">
                    <div
                        data-drag-over={dragOver || undefined}
                        className={cn(
                            'flex min-w-0 items-center gap-2 rounded-md',
                            !fileName && 'flex-col justify-center border border-dashed border-border p-6',
                            dragOver && 'bg-primary/5 outline-2 outline-offset-4 outline-dashed outline-primary',
                        )}
                    >
                        {!fileName && (
                            <p className="text-[13px] text-muted-foreground">{t('articles', 'risDropHere')}</p>
                        )}
                        <input
                            type="file"
                            onChange={handleFileChange}
                            className="hidden"
                            id="ris-file-input"
                        />
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="shrink-0"
                            disabled={importing}
                            onClick={() => document.getElementById('ris-file-input')?.click()}
                        >
                            <Upload className="h-4 w-4 mr-2"/>
                            {t('articles', 'risSelectFile')}
                        </Button>
                        {fileName && (
                            <span className="text-[13px] text-muted-foreground truncate" title={fileName}>
                                {fileName}
                            </span>
                        )}
                    </div>

                    {reading && (
                        <p className="text-[13px] text-muted-foreground" role="status">
                            {t('articles', 'risReading')}
                        </p>
                    )}

                    {records.length > 0 && risFile && risFile.encoding !== 'utf-8' && (
                        <p className="text-[13px] text-muted-foreground">
                            {fill(t('articles', 'risNotUtf8'), {encoding: risFile.encoding})}
                        </p>
                    )}

                    {!finished && databases.length > 0 && (
                        <p className="wrap-anywhere text-[13px] text-foreground" role="status">
                            {mixedNote(databases)}
                        </p>
                    )}

                    {forSearch && (
                        <p className="wrap-anywhere text-[13px] text-foreground">
                            {fill(t('search', 'forSearch'), {
                                source: forSearch.name,
                                date: formatCalendarDate(forSearch.searchedOn),
                            })}
                        </p>
                    )}

                    {/* Of a given search, the file is news only when another one has it. */}
                    {!started && (!forSearch || (seen?.search && seen.search.id !== forSearch.search.id)) && (
                        <FileSeenNotice seen={seen}/>
                    )}

                    {importing && (
                        <div className="space-y-1">
                            <Progress
                                className="h-2"
                                aria-label={progressText}
                                // The primitive keeps `value` for its bar: Radix needs it said here.
                                aria-valuenow={total ? Math.round((done / total) * 100) : 0}
                                value={total ? (done / total) * 100 : 0}
                            />
                            <p className="text-[13px] text-muted-foreground">{progressText}</p>
                        </div>
                    )}

                    {summary && (
                        <div className="space-y-2 text-[13px] text-foreground">
                            {sourceRecorded && (
                                <p className="wrap-anywhere">
                                    {fill(tn('articles', summary.created + summary.skipped, 'risResultSourceOne', 'risResultSource'), {
                                        source: sourceRecorded,
                                    })}
                                </p>
                            )}
                            {summary.created > 0 && <p>{fill(t('articles', 'risResultCreated'), {n: count(summary.created)})}</p>}
                            {summary.leftOut.records > 0 && (
                                <p>
                                    {fill(t('articles', 'risResultLeftOut'), {
                                        n: count(summary.leftOut.records),
                                        fields: fieldNames(summary.leftOut.fields),
                                    })}
                                </p>
                            )}
                            {summary.skipped > 0 && (
                                <p>
                                    {fill(t('articles', summary.skipped === 1 ? 'risResultSkippedOne' : 'risResultSkippedMany'), {
                                        n: count(summary.skipped),
                                    })}
                                </p>
                            )}
                            {toldJoined && (
                                <p className="wrap-anywhere">
                                    {fill(t('search', 'fileJoined'), {
                                        source: searchSourceLabel(joined.source, joined.source_label),
                                        date: formatCalendarDate(joined.searched_on),
                                    })}
                                    {sentText && ` ${t('search', 'fileJoinedTextNotSaved')}`}
                                </p>
                            )}
                            {refused.length > 0 && (
                                <>
                                    <p>{fill(t('articles', 'risResultFailed'), {n: count(refused.length)})}</p>
                                    <CappedList rows={failedRows}/>
                                </>
                            )}
                            {outcome && summary.created > 0 && (
                                <Button asChild variant="outline" size="sm">
                                    <GuardedLink to={{search: '?tab=screening'}} onLeave={() => handleOpenChange(false)}>
                                        {t('articles', 'risGoToScreening')}
                                    </GuardedLink>
                                </Button>
                            )}
                        </div>
                    )}

                    {asksSearch && (
                        <ImportSearchFields value={draft} onChange={setDraft} disabled={searchLocked}/>
                    )}

                    {unreadRows.length > 0 && (
                        <div className="space-y-2 text-[13px] text-foreground">
                            <p>{tn('articles', unreadRows.length, 'risUnreadLinesOne', 'risUnreadLines')}</p>
                            <CappedList rows={unreadRows}/>
                        </div>
                    )}

                    {!finished && records.length > 0 && (
                        <div className="space-y-2">
                            <p className="text-[13px] text-muted-foreground">
                                {tn('articles', records.length, 'risRecordsFoundOne', 'risRecordsFound')}
                            </p>
                            <ScrollArea className="h-[140px] rounded-md border border-border/40 p-3">
                                <ul className="wrap-anywhere text-[13px] text-foreground space-y-1 list-none">
                                    {previewTitles.map((line, i) => (
                                        <li key={i}>{line}</li>
                                    ))}
                                </ul>
                            </ScrollArea>
                        </div>
                    )}
                </DialogBody>

                {(otherFileOfLost || withoutRecords || alert) && (
                    <DialogError>
                        {otherFileOfLost && <p>{t('search', 'errLost')}</p>}
                        {withoutRecords && <ImportFileProblem format={withoutRecords}/>}
                        {alert && <p>{alert}</p>}
                    </DialogError>
                )}

                <DialogFooter>
                    {finished ? (
                        <Button size="sm" onClick={() => handleOpenChange(false)}>
                            {t('articles', 'risDone')}
                        </Button>
                    ) : (
                        <>
                            <Button size="sm" variant="outline" onClick={() => handleOpenChange(false)} disabled={importing}>
                                {t('common', 'cancel')}
                            </Button>
                            <Button
                                size="sm"
                                onClick={() => runImport(stopped?.progress ?? null)}
                                disabled={records.length === 0 || importing || otherFileOfLost || (asksSearch && !isSearchDraftReady(draft))}
                                aria-describedby={searchProblem ? 'ris-search-problem' : undefined}
                            >
                                {importing ? (
                                    <>
                                        <Loader2 className="h-4 w-4 mr-2 animate-spin"/>
                                        {t('articles', 'risImporting')}
                                    </>
                                ) : stopped ? (
                                    t('articles', 'risContinue')
                                ) : (
                                    tn('articles', records.length, 'risImportCountOne', 'risImportCount')
                                )}
                            </Button>
                            {searchProblem && (
                                <p
                                    id="ris-search-problem"
                                    className="text-[13px] text-muted-foreground sm:order-first sm:mr-auto sm:self-center"
                                >
                                    {searchProblem}
                                </p>
                            )}
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
            <ConfirmAction
                open={asksToClose}
                onOpenChange={setAsksToClose}
                title={t('articles', 'risCloseTitle')}
                about={t('articles', 'risCloseAbout')}
                confirmLabel={t('common', 'close')}
                cancelLabel={t('articles', 'keepOpen')}
                onConfirm={() => {
                    reset();
                    onOpenChange(false);
                }}
            />
        </Dialog>
    );
}
