/**
 * ArticlesListDialogs — the delete-one and bulk-delete confirmation dialogs
 * for ArticlesList. Extracted out of ArticlesList.tsx to keep that file
 * under the file-size fitness cap (`scripts/fitness/check_file_size.py`).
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
} from "@/components/ui/alert-dialog";
import {t} from "@/lib/copy";

/** The delete endpoint's cap on one request (`ArticleIdsSelection.ids`). */
const MAX_DELETE_IDS = 10_000;

interface ArticlesListDialogsProps {
    deleteOpen: boolean;
    /** The article the open dialog is about; undefined once it is gone. */
    deleteTitle: string | undefined;
    onDeleteOpenChange: (open: boolean) => void;
    onConfirmDelete: () => void;
    bulkOpen: boolean;
    onBulkOpenChange: (open: boolean) => void;
    onConfirmBulkDelete: () => void;
    bulkCount: number;
    deleting: boolean;
}

export function ArticlesListDialogs({
    deleteOpen,
    deleteTitle,
    onDeleteOpenChange,
    onConfirmDelete,
    bulkOpen,
    onBulkOpenChange,
    onConfirmBulkDelete,
    bulkCount,
    deleting,
}: ArticlesListDialogsProps) {
    const overLimit = bulkCount > MAX_DELETE_IDS;
    return (
        <>
            {/* Delete Confirmation Dialog */}
            <AlertDialog open={deleteOpen} onOpenChange={onDeleteOpenChange}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('articles', 'listConfirmDelete')}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {deleteTitle && (
                                <span className="mb-2 block break-words font-medium text-foreground">{deleteTitle}</span>
                            )}
                            {t('articles', 'listConfirmDeleteDesc')}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('articles', 'listCancel')}</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={onConfirmDelete}
                            disabled={deleting}
                            variant="destructive"
                        >
                            {deleting ? t('articles', 'listDeleting') : t('articles', 'listDelete')}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            {/* Bulk Delete Confirmation Dialog */}
            <AlertDialog open={bulkOpen} onOpenChange={onBulkOpenChange}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('articles', 'listConfirmBulkDelete')}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {overLimit
                                ? t('articles', 'listDeleteOverLimit')
                                : t('articles', 'listConfirmBulkDeleteDesc').replace('{{n}}', String(bulkCount))}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('articles', 'listCancel')}</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={onConfirmBulkDelete}
                            disabled={deleting || overLimit}
                            variant="destructive"
                        >
                            {deleting
                                ? t('articles', 'listDeleting')
                                : t('articles', 'listDeleteCount').replace('{{n}}', String(bulkCount))}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
