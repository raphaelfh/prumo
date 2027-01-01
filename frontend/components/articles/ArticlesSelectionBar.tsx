/**
 * ArticlesSelectionBar: the toolbar block shown while rows are selected in
 * ArticlesList (selected count and the manager-only bulk actions). Extracted
 * out of ArticlesList.tsx to keep that file under the file-size fitness cap.
 */

import {useState} from "react";
import {ListChecks, Trash2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {IconButton} from "@/components/patterns/IconButton";
import {SameArticleButton} from "@/components/screening/duplicates/SameArticleButton";
import {t} from "@/lib/copy";
import {ExternalSelectionDialog} from "./ExternalSelectionDialog";

interface ArticlesSelectionBarProps {
    projectId: string;
    /** The selected reports still in the list: what a bulk action sends to the server. */
    articleIds: string[];
    selectedCount: number;
    isManager: boolean;
    onDelete: () => void;
    deleting: boolean;
    /** Reports were marked as externally selected: the caller clears its selection and refreshes. */
    onSelected: () => void;
}

export function ArticlesSelectionBar({
    projectId,
    articleIds,
    selectedCount,
    isManager,
    onDelete,
    deleting,
    onSelected,
}: ArticlesSelectionBarProps) {
    const [externalOpen, setExternalOpen] = useState(false);
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2 animate-in fade-in duration-200">
            <span className="text-[11px] font-medium text-foreground tabular-nums">
                {t('articles', 'listSelectedCount').replace('{{n}}', String(selectedCount))}
            </span>
            {isManager && <SameArticleButton articleIds={articleIds} size="sm"/>}
            {isManager && (
                <IconButton
                    label={t('external', 'markAction')}
                    side="bottom"
                    onClick={() => setExternalOpen(true)}
                    icon={<ListChecks className="h-4 w-4" strokeWidth={1.5}/>}
                />
            )}
            {isManager && (
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={onDelete}
                    disabled={deleting}
                    className="text-destructive hover:text-destructive"
                >
                    <Trash2 className="mr-1 h-3 w-3"/>
                    {t('articles', 'listDelete')}
                </Button>
            )}
            {isManager && (
                <ExternalSelectionDialog
                    projectId={projectId}
                    articleIds={articleIds}
                    open={externalOpen}
                    onOpenChange={setExternalOpen}
                    onSelected={onSelected}
                />
            )}
        </div>
    );
}
