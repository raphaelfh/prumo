/**
 * The Articles list on a narrow viewport: one card per article. Above the
 * windowing threshold only the cards near the viewport mount (`useRecordWindow`).
 */
import {Fragment} from "react";
import {MoreHorizontal} from "lucide-react";
import {ListRowCard, WindowSpacer} from "@/components/shared/list";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {useRecordWindow} from "@/hooks/useRecordWindow";
import {sourceChip} from "@/lib/articlesListDisplay";
import {t} from "@/lib/copy";
import type {Article} from "@/types/article";
import {ArticleRowMenu, type ArticleRowActions} from "./ArticleRowMenu";

// Pixel height the window estimates with; a card is measured once mounted.
const CARD_HEIGHT = 82;

interface ArticlesCardListProps {
    articles: Article[];
    /** The element that scrolls the cards: the window follows its viewport. */
    scroller: HTMLElement | null;
    selectedIds: ReadonlySet<string>;
    actions: ArticleRowActions;
}

export function ArticlesCardList({articles, scroller, selectedIds, actions}: ArticlesCardListProps) {
    const cardWindow = useRecordWindow({
        count: articles.length,
        scroller,
        rowHeight: CARD_HEIGHT,
        headerHeight: 0,
        itemKey: (index) => articles[index].id,
    });
    const mounted = cardWindow.indexes ?? articles.map((_, index) => index);
    return (
        <>
            <WindowSpacer height={cardWindow.before} as="div"/>
            {mounted.map((index) => {
                const article = articles[index];
                return (
                    <Fragment key={article.id}>
                        {cardWindow.gap?.index === index && <WindowSpacer height={cardWindow.gap.height} as="div"/>}
                        <div ref={cardWindow.measureElement} data-index={index} {...cardWindow.rowFocusProps(index)}>
                            <ListRowCard
                                leading={
                                    <Checkbox
                                        checked={selectedIds.has(article.id)}
                                        onCheckedChange={(checked) => actions.onSelect(article.id, checked as boolean)}
                                        aria-label={t('articles', 'listSelectArticle').replace('{{title}}', article.title ?? t('articles', 'listArticle'))}
                                        className="h-3.5 w-3.5 rounded-sm"
                                    />
                                }
                                title={article.title ?? t('articles', 'listUntitled')}
                                subtitle={article.authors?.slice(0, 2).join(', ') || undefined}
                                meta={
                                    <>
                                        <span className="uppercase">{sourceChip(article.ingestion_source)}</span>
                                        {article.publication_year != null && <span>{article.publication_year}</span>}
                                        {article.journal_title && <span className="italic">{article.journal_title}</span>}
                                        {article.sync_state && article.sync_state !== "active" && <span>{article.sync_state}</span>}
                                    </>
                                }
                                primaryAction={
                                    <ArticleRowMenu
                                        articleId={article.id}
                                        actions={actions}
                                        trigger={
                                            <Button size="sm" variant="ghost" className="gap-1" onClick={(e) => e.stopPropagation()}>
                                                <MoreHorizontal className="h-3.5 w-3.5"/>
                                            </Button>
                                        }
                                    />
                                }
                                onClick={() => actions.onOpen(article.id)}
                            />
                        </div>
                    </Fragment>
                );
            })}
            <WindowSpacer height={cardWindow.after} as="div"/>
        </>
    );
}
