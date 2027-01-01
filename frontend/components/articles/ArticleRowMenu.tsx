/** The action menu of one article, behind the table's and the card's own trigger. */
import type {ReactNode} from "react";
import {FileText, Trash2, Upload} from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {t} from "@/lib/copy";

/** What a row of the Articles list can do; each handler takes the article's id. */
export interface ArticleRowActions {
    canAttach: boolean;
    canDelete: boolean;
    onOpen: (articleId: string) => void;
    onSelect: (articleId: string, checked: boolean) => void;
    onUpload: (articleId: string) => void;
    onDelete: (articleId: string) => void;
}

interface ArticleRowMenuProps {
    articleId: string;
    actions: ArticleRowActions;
    trigger: ReactNode;
}

export function ArticleRowMenu({articleId, actions, trigger}: ArticleRowMenuProps) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                    onClick={(e) => {
                        e.stopPropagation();
                        actions.onOpen(articleId);
                    }}
                    className="text-xs"
                >
                    <FileText className="mr-2 h-3.5 w-3.5"/>
                    {t('articles', 'listViewDetails')}
                </DropdownMenuItem>
                {actions.canAttach && (
                    <DropdownMenuItem
                        onClick={(e) => {
                            e.stopPropagation();
                            actions.onUpload(articleId);
                        }}
                        className="text-xs"
                    >
                        <Upload className="mr-2 h-3.5 w-3.5"/>
                        {t('articles', 'listAttachFile')}
                    </DropdownMenuItem>
                )}
                {actions.canDelete && (
                    <>
                        <DropdownMenuSeparator/>
                        <DropdownMenuItem
                            onClick={(e) => {
                                e.stopPropagation();
                                actions.onDelete(articleId);
                            }}
                            className="text-xs text-destructive focus:text-destructive"
                        >
                            <Trash2 className="mr-2 h-3.5 w-3.5"/>
                            {t('articles', 'listDelete')}
                        </DropdownMenuItem>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
