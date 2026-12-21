/**
 * RIS import dialog: parses the file in the browser, previews the records,
 * sends them to the typed import endpoint and shows what happened (created,
 * already in the project, failed rows) with a way on to Screening.
 */

import {useState} from 'react';
import {Link} from 'react-router';
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import {ScrollArea} from '@/components/ui/scroll-area';
import {FileText, Loader2, Upload} from 'lucide-react';
import {mapRisRecordToArticle, type ParsedRisRecord, parseRisFile} from '@/lib/risParser';
import {useImportRis} from '@/hooks/articles/useImportRis';
import {type RisImportFailure, type RisImportResult, rejectedRows} from '@/services/articleImportService';
import {t} from '@/lib/copy';

const MAX_RIS_RECORDS = 5000;

const FAILURE_REASON_KEY = {
    MISSING_TITLE: 'risReasonMissingTitle',
    FIELD_TOO_LONG: 'risReasonFieldTooLong',
    INSERT_FAILED: 'risReasonInsertFailed',
} as const;

const fill = (template: string, values: Record<string, string | number>) =>
    template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key] ?? ''));

interface RISImportDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId: string;
    onImportComplete?: () => void;
}

export function RISImportDialog({
                                    open,
                                    onOpenChange,
                                    projectId,
                                    onImportComplete,
                                }: RISImportDialogProps) {
    const [records, setRecords] = useState<ParsedRisRecord[]>([]);
    const [fileName, setFileName] = useState<string | null>(null);
    const [result, setResult] = useState<RisImportResult | null>(null);
    // Rows named by a refused import (a file with nothing importable answers 422).
    const [rejected, setRejected] = useState<RisImportFailure[]>([]);
    const importRis = useImportRis(projectId);
    const importing = importRis.isPending;
    const [error, setError] = useState<string | null>(null);

    const reset = () => {
        setRecords([]);
        setFileName(null);
        setError(null);
        setResult(null);
        setRejected([]);
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        reset();
        if (!file) return;
        setFileName(file.name);
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const text = reader.result as string;
                const parsed = parseRisFile(text);
                if (parsed.length === 0) {
                    setError(t('articles', 'risNoRecords'));
                    setRecords([]);
                } else {
                    setRecords(parsed);
                    setError(null);
                }
            } catch (err) {
                const message = err instanceof Error ? err.message : t('articles', 'risReadError');
                setError(message);
                setRecords([]);
            }
        };
        reader.onerror = () => {
            setError(t('articles', 'risFileReadFailed'));
            setRecords([]);
        };
        reader.readAsText(file, 'UTF-8');
    };

    const handleImport = () => {
        if (records.length === 0) return;
        if (records.length > MAX_RIS_RECORDS) {
            setError(fill(t('articles', 'risTooMany'), {max: MAX_RIS_RECORDS}));
            return;
        }
        setError(null);
        setRejected([]);
        importRis.mutate(records.map(mapRisRecordToArticle), {
            onSuccess: (r) => {
                setResult(r);
                if (r.created > 0) onImportComplete?.();
            },
            onError: (e) => {
                setError(e.message);
                setRejected(rejectedRows(e));
            },
        });
    };

    const handleOpenChange = (next: boolean) => {
        if (!next && importing) return;
        if (!next && records.length > 0 && !result) {
            if (window.confirm(t('articles', 'risCloseConfirm'))) {
                reset();
                onOpenChange(false);
            }
            return;
        }
        if (!next) reset();
        onOpenChange(next);
    };

    const failures = result?.failed ?? rejected;
    const failedRows = failures.map((f) =>
        fill(t('articles', 'risFailedRow'), {
            n: f.index + 1,
            title: f.title || t('articles', 'risNoTitle'),
            reason: fill(t('articles', FAILURE_REASON_KEY[f.reason]), {fields: f.fields.join(', ')}),
        }),
    );

    const previewTitles = records.slice(0, 10).map((r, i) => {
        const title = r.fields['TI']?.[0] ?? r.fields['T1']?.[0] ?? t('articles', 'risNoTitle');
        return `${i + 1}. ${title.length > 60 ? title.slice(0, 60) + '…' : title}`;
    });

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent size="md">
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
                    <div className="flex items-center gap-2">
                        <input
                            type="file"
                            accept=".ris,text/plain,application/x-research-info-systems"
                            onChange={handleFileChange}
                            className="hidden"
                            id="ris-file-input"
                        />
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="shrink-0"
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

                    {error && (
                        <p className="text-sm text-destructive" role="alert">
                            {error}
                        </p>
                    )}

                    {(result || failures.length > 0) && (
                        <div className="space-y-2 text-[13px] text-foreground">
                            {result && result.created > 0 && <p>{fill(t('articles', 'risResultCreated'), {n: result.created})}</p>}
                            {result && result.skipped > 0 && <p>{fill(t('articles', 'risResultSkipped'), {n: result.skipped})}</p>}
                            {failures.length > 0 && (
                                <>
                                    <p>{fill(t('articles', 'risResultFailed'), {n: failures.length})}</p>
                                    <ScrollArea className="h-[140px] rounded-md border border-border/40 p-3">
                                        <ul className="space-y-1 list-none">
                                            {failedRows.map((line, i) => (
                                                <li key={i}>{line}</li>
                                            ))}
                                        </ul>
                                    </ScrollArea>
                                </>
                            )}
                            {result && result.created > 0 && (
                                <Link
                                    to={{search: '?tab=screening'}}
                                    onClick={() => handleOpenChange(false)}
                                    className="inline-block text-[13px] underline-offset-4 hover:underline"
                                >
                                    {t('articles', 'risGoToScreening')}
                                </Link>
                            )}
                        </div>
                    )}

                    {!result && records.length > 0 && (
                        <div className="space-y-2">
                            <p className="text-[13px] text-muted-foreground">
                                {records.length} {t('articles', 'risRecordsFound')}
                            </p>
                            <ScrollArea className="h-[140px] rounded-md border border-border/40 p-3">
                                <ul className="text-[13px] text-foreground space-y-1 list-none">
                                    {previewTitles.map((line, i) => (
                                        <li key={i}>{line}</li>
                                    ))}
                                </ul>
                            </ScrollArea>
                        </div>
                    )}
                </DialogBody>

                <DialogFooter>
                    {result ? (
                        <Button size="sm" onClick={() => handleOpenChange(false)}>
                            {t('articles', 'risDone')}
                        </Button>
                    ) : (
                        <>
                            <Button size="sm" variant="outline" onClick={() => handleOpenChange(false)} disabled={importing}>
                                {t('common', 'cancel')}
                            </Button>
                            <Button size="sm" onClick={handleImport} disabled={records.length === 0 || importing}>
                                {importing ? (
                                    <>
                                        <Loader2 className="h-4 w-4 mr-2 animate-spin"/>
                                        {t('articles', 'risImporting')}
                                    </>
                                ) : (
                                    `${t('articles', 'risImportCount')} ${records.length} article(s)`
                                )}
                            </Button>
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
