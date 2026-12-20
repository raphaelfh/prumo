/**
 * ArticlesSelectionBar: the toolbar block shown while rows are selected in
 * ArticlesList (selected count and the manager-only bulk actions). Extracted
 * out of ArticlesList.tsx to keep that file under the file-size fitness cap.
 */

import {Trash2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {t} from "@/lib/copy";

interface ArticlesSelectionBarProps {
    selectedCount: number;
    isManager: boolean;
    onDelete: () => void;
    deleting: boolean;
}

export function ArticlesSelectionBar({selectedCount, isManager, onDelete, deleting}: ArticlesSelectionBarProps) {
    return (
        <div className="flex items-center gap-2 animate-in fade-in duration-200">
            <span className="text-[11px] font-medium text-foreground tabular-nums">
                {t('articles', 'listSelectedCount').replace('{{n}}', String(selectedCount))}
            </span>
            {isManager && (
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={onDelete}
                    disabled={deleting}
                    className="h-6 text-[11px] text-destructive hover:text-destructive hover:bg-destructive/10"
                >
                    <Trash2 className="mr-1 h-3 w-3"/>
                    {t('articles', 'listDelete')}
                </Button>
            )}
        </div>
    );
}
