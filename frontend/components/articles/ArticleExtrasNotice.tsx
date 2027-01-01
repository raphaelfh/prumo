/**
 * What the article list cannot show or search yet: the abstracts and the columns off by default are
 * read only when they are asked for. Without it a search would miss articles and not say so.
 */
import {Button} from "@/components/ui/button";
import {t} from "@/lib/copy";

interface ArticleExtrasNoticeProps {
    searching: boolean;
    reading: boolean;
    failed: boolean;
    onRetry: () => void;
}

export function ArticleExtrasNotice({searching, reading, failed, onRetry}: ArticleExtrasNoticeProps) {
    return (
        <>
            {/* Always here: a live region that comes with its text is not read out. */}
            <p role="status" className="shrink-0 text-[13px] text-muted-foreground empty:hidden">
                {reading && !failed && t('articles', searching ? 'listSearchReadingAbstracts' : 'listReadingColumns')}
            </p>
            {failed && (
                <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 text-[13px] text-destructive">
                    {t('articles', searching ? 'listSearchAbstractsFailed' : 'listColumnsFailed')}
                    <Button size="sm" variant="outline" className="text-foreground" onClick={onRetry}>{t('common', 'tryAgain')}</Button>
                </div>
            )}
        </>
    );
}
