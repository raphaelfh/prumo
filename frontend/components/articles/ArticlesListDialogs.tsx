/**
 * ArticlesListDialogs — the delete-one and bulk-delete confirmation dialogs
 * for ArticlesList. Extracted out of ArticlesList.tsx to keep that file
 * under the file-size fitness cap (`scripts/fitness/check_file_size.py`).
 */

import {type ReactNode, useRef, useState} from "react";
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
import {focusedOpener, returnFocus} from "@/lib/dialogOpener";

/** The delete endpoint's cap on one request (`ArticleIdsSelection.ids`). */
const MAX_DELETE_IDS = 10_000;

interface ConfirmDeleteProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => void;
    title: string;
    /** What goes with the articles, or why they cannot go. */
    description: ReactNode;
    confirmLabel: string;
    disabled: boolean;
    /** Where the focus goes once it is confirmed: what opened the dialog leaves with the articles. */
    afterDelete: () => HTMLElement | null;
}

function ConfirmDelete({
    open,
    onOpenChange,
    onConfirm,
    title,
    description,
    confirmLabel,
    disabled,
    afterDelete,
}: ConfirmDeleteProps) {
    // Read during the render that opens: by the effects, the row menu that held the opener is closed.
    const [opening, setOpening] = useState<{open: boolean; opener: HTMLElement | null}>({open: false, opener: null});
    if (opening.open !== open) setOpening({open, opener: open ? focusedOpener() : opening.opener});
    const isConfirmed = useRef(false);
    return (
        <AlertDialog open={open} onOpenChange={onOpenChange}>
            <AlertDialogContent
                onCloseAutoFocus={(event) => {
                    returnFocus(event, isConfirmed.current ? null : opening.opener, afterDelete);
                    isConfirmed.current = false;
                }}
            >
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    <AlertDialogDescription>{description}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>{t('articles', 'listCancel')}</AlertDialogCancel>
                    <AlertDialogAction
                        onClick={() => {
                            isConfirmed.current = true;
                            onConfirm();
                        }}
                        disabled={disabled}
                        variant="destructive"
                    >
                        {confirmLabel}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

interface ArticlesListDialogsProps extends Pick<ConfirmDeleteProps, 'afterDelete'> {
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
    afterDelete,
}: ArticlesListDialogsProps) {
    const overLimit = bulkCount > MAX_DELETE_IDS;
    const count = bulkCount.toLocaleString('en-US');
    const isOne = bulkCount === 1;
    return (
        <>
            <ConfirmDelete
                open={deleteOpen}
                onOpenChange={onDeleteOpenChange}
                onConfirm={onConfirmDelete}
                title={t('articles', 'listConfirmDelete')}
                description={
                    <>
                        {deleteTitle && (
                            <span className="mb-2 block break-words font-medium text-foreground">{deleteTitle}</span>
                        )}
                        {t('articles', 'listConfirmDeleteDesc')}
                    </>
                }
                confirmLabel={t('articles', 'listDelete')}
                disabled={deleting}
                afterDelete={afterDelete}
            />
            <ConfirmDelete
                open={bulkOpen}
                onOpenChange={onBulkOpenChange}
                onConfirm={onConfirmBulkDelete}
                title={isOne ? t('articles', 'listConfirmDelete') : t('articles', 'listConfirmBulkDelete').replace('{{n}}', count)}
                description={t(
                    'articles',
                    overLimit ? 'listDeleteOverLimit' : isOne ? 'listConfirmDeleteDesc' : 'listConfirmBulkDeleteDesc',
                )}
                confirmLabel={isOne ? t('articles', 'listDeleteOne') : t('articles', 'listDeleteCount').replace('{{n}}', count)}
                disabled={deleting || overLimit}
                afterDelete={afterDelete}
            />
        </>
    );
}
