/**
 * The Articles list on a narrow viewport: one card per article. Above the
 * windowing threshold only the cards near the viewport mount (`useRecordWindow`).
 */
import {Fragment} from "react";
import {MoreHorizontal} from "lucide-react";
import {ListRowCard, WindowSpacer} from "@/components/shared/list";
import {IconButton} from "@/components/patterns/IconButton";
import {Checkbox} from "@/components/ui/checkbox";
import {useRecordWindow} from "@/hooks/useRecordWindow";
import type {RecordSourceOf} from "@/hooks/screening/useRecordSource";
import {t} from "@/lib/copy";
import type {LibraryArticle} from "@/lib/libraryArticle";
import {ArticleRowMenu, type ArticleRowActions} from "./ArticleRowMenu";

// Pixel height the window estimates with; a card is measured once mounted.
const CARD_HEIGHT = 82;

interface ArticlesCardListProps {
    articles: LibraryArticle[];
    /** The element that scrolls the cards: the window follows its viewport. */
    scroller: HTMLElement | null;
    selectedIds: ReadonlySet<string>;
    sourceOf: RecordSourceOf;
    actions: ArticleRowActions;
}

export function ArticlesCardList({articles, scroller, selectedIds, sourceOf, actions}: ArticlesCardListProps) {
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
                                    />
                                }
                                title={article.title ?? t('articles', 'listUntitled')}
                                subtitle={article.authors?.slice(0, 2).join(', ') || undefined}
                                meta={
                                    <>
                                        <span>{sourceOf(article.id, article.ingestion_source)}</span>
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
                                            <IconButton
                                                label={t('articles', 'listRowActions')}
                                                onClick={(e) => e.stopPropagation()}
                                                icon={<MoreHorizontal/>}
                                            />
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
