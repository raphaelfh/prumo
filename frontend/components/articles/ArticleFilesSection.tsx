/**
 * ArticleFilesSection — the article editor's files card.
 *
 * Presentational: it renders the stored file list, the empty state, and the
 * delete confirmation, and reports intent through callbacks. It deliberately
 * imports nothing from `@/services/` and does not call `toast` — every async
 * concern (loading, deleting, downloading) stays with ArticleForm, which owns
 * the article's identity.
 */

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/patterns/IconButton';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {Plus, Trash2, Upload} from 'lucide-react';
import {t} from '@/lib/copy';
import {ArticleFileRow, OpenFileButtons} from './ArticleFileRow';
import type {FileRole} from '@/lib/file-constants';
import type {ArticleFileRecord} from '@/services/articlesService';

/**
 * A file the user attached before the article row existed. It lives only in this
 * tree: a `File` cannot be re-fetched, so nothing may unmount the form while one
 * of these is still unsent.
 */
export interface StagedArticleFile {
    id: string;
    file: File;
    role: FileRole;
    error?: string;
}

interface ArticleFilesSectionProps {
    files: ArticleFileRecord[];
    stagedFiles: StagedArticleFile[];
    onRemoveStaged: (id: string) => void;
    /** The file awaiting delete confirmation, or null when the dialog is closed. */
    fileToDelete: ArticleFileRecord | null;
    deleting: boolean;
    onView: (file: ArticleFileRecord) => void;
    onDownload: (file: ArticleFileRecord) => void;
    onRequestDelete: (file: ArticleFileRecord) => void;
    onCancelDelete: () => void;
    onConfirmDelete: () => void;
    onAddFiles: () => void;
    /** False for a read-only viewer: the row policy refuses their delete, so the control is not offered. */
    canEdit: boolean;
    /** The files of a save are fixed while it runs: one added or taken out now would be lost, or sent all the same. */
    saving: boolean;
}

export function ArticleFilesSection({
                                        files,
                                        stagedFiles,
                                        onRemoveStaged,
                                        fileToDelete,
                                        deleting,
                                        onView,
                                        onDownload,
                                        onRequestDelete,
                                        onCancelDelete,
                                        onConfirmDelete,
                                        onAddFiles,
                                        canEdit,
                                        saving,
                                    }: ArticleFilesSectionProps) {
    return (
        <>
            <Card className="rounded-md border-border/40 shadow-elev-popover">
                <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 p-4 pb-2">
                    <div className="min-w-0 space-y-1.5">
                        <CardTitle className="text-[13px] font-medium leading-none">
                            {t('articles', 'articleFiles')}
                        </CardTitle>
                        <CardDescription className="text-[12px] text-muted-foreground/70">
                            {t('articles', 'articleFilesDesc')}
                        </CardDescription>
                    </div>
                    {canEdit && (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="shrink-0"
                            disabled={saving}
                            onClick={onAddFiles}
                        >
                            <Plus className="mr-1.5 h-3.5 w-3.5"/>
                            {t('articles', 'addFiles')}
                        </Button>
                    )}
                </CardHeader>
                <CardContent className="p-4 pt-2">
                    {files.length > 0 || stagedFiles.length > 0 ? (
                        <ul className="space-y-2">
                            {stagedFiles.map((staged) => (
                                <ArticleFileRow
                                    key={staged.id}
                                    name={staged.file.name}
                                    role={staged.role}
                                    bytes={staged.file.size}
                                    staged
                                    failed={Boolean(staged.error)}
                                >
                                    <IconButton
                                        label={t('articles', 'stagedRemoveAria')}
                                        className="text-destructive hover:text-destructive"
                                        disabled={saving}
                                        onClick={() => onRemoveStaged(staged.id)}
                                        icon={<Trash2 />}
                                    />
                                </ArticleFileRow>
                            ))}
                            {files.map((file) => (
                                <ArticleFileRow
                                    key={file.id}
                                    name={file.original_filename}
                                    role={file.file_role}
                                    bytes={file.bytes}
                                >
                                    <OpenFileButtons onView={() => onView(file)} onDownload={() => onDownload(file)}/>
                                    {canEdit && (
                                        <IconButton
                                            label={t('articles', 'removeFile')}
                                            className="text-destructive hover:text-destructive"
                                            onClick={() => onRequestDelete(file)}
                                            icon={<Trash2 />}
                                        />
                                    )}
                                </ArticleFileRow>
                            ))}
                        </ul>
                    ) : (
                        <div className="py-8 text-center text-[13px] text-muted-foreground">
                            <Upload className="mx-auto mb-3 h-9 w-9 opacity-40"/>
                            <p>{t('articles', 'noFilesAddedYet')}</p>
                            <p className="mt-1 text-[11px]">{t('articles', 'addFilesHint')}</p>
                        </div>
                    )}
                </CardContent>
            </Card>

            <AlertDialog open={fileToDelete !== null} onOpenChange={(open) => !open && onCancelDelete()}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('articles', 'confirmRemove')}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {t('articles', 'confirmRemoveFile')} &quot;{fileToDelete?.original_filename}&quot;? {t('articles', 'confirmRemoveDesc')}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={deleting}>{t('common', 'cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={onConfirmDelete}
                            disabled={deleting}
                            variant="destructive"
                        >
                            {deleting ? t('articles', 'removing') : t('articles', 'remove')}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
