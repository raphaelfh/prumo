/**
 * One file of an article: its name, role and size, and what can be done with it.
 * The name is never cut: in a narrow card the actions go below it.
 */
import {FILE_ROLE_LABELS, type FileRole} from '@/lib/file-constants';
import type {ReactNode} from 'react';
import {Download, Eye, FileText} from 'lucide-react';

import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

interface ArticleFileRowProps {
    name: string | null | undefined;
    role: string | null | undefined;
    bytes: number | null | undefined;
    /** Chosen, and sent with the next save. */
    staged?: boolean;
    failed?: boolean;
    /** What can be done with it. */
    children: ReactNode;
}

export function ArticleFileRow({name, role, bytes, staged, failed, children}: ArticleFileRowProps) {
    return (
        <li className={cn('@container/file rounded-md border border-border/50 px-2 py-2', staged && 'border-dashed')}>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                <div className="flex min-w-0 basis-full items-start gap-2 @sm/file:flex-1 @sm/file:basis-0">
                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"/>
                    <div className="min-w-0">
                        <p className="text-[13px] font-medium wrap-anywhere">{name || 'document.pdf'}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">{FILE_ROLE_LABELS[role as FileRole] ?? role}</Badge>
                            {bytes != null && (
                                <span className="text-[11px] text-muted-foreground">
                                    {(bytes / 1024 / 1024).toFixed(2)} MB
                                </span>
                            )}
                            {staged && (
                                <span className="text-[11px] text-muted-foreground/70">{t('articles', 'stagedPending')}</span>
                            )}
                        </div>
                        {failed && (
                            <p className="mt-1 text-[11px] text-destructive">{t('articles', 'stagedUploadFailed')}</p>
                        )}
                    </div>
                </div>
                <div className="ml-auto flex shrink-0 gap-1">{children}</div>
            </div>
        </li>
    );
}

/** What everybody may do with a stored file. */
export function OpenFileButtons({onView, onDownload}: {onView: () => void; onDownload: () => void}) {
    return (
        <>
            <Button type="button" size="sm" variant="ghost" onClick={onView}>
                <Eye className="mr-1 h-3 w-3"/>
                {t('articles', 'formViewPdf')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onDownload}>
                <Download className="mr-1 h-3 w-3"/>
                {t('articles', 'formDownloadPdf')}
            </Button>
        </>
    );
}
