/**
 * Search, filter, sort and facets of the Articles list. Pure over the whole
 * list, so they act on every article and not only on the mounted rows.
 */
import type {FilterValues} from '@/components/shared/list';
import type {ArticleExtraColumn, ArticleExtras, LibraryArticle} from '@/lib/libraryArticle';

export type SortField =
    | 'title'
    | 'authors'
    | 'journal_title'
    | 'publication_year'
    | 'created_at'
    | 'has_main_file';
export type SortDirection = 'asc' | 'desc';

/** What the search reads beside the list itself: fetched with the first search. */
export const SEARCH_EXTRAS = ['abstract', 'mesh_terms'] as const satisfies readonly ArticleExtraColumn[];

/**
 * The lower-case text the search reads, by article id. Derived once per list:
 * lower-casing 25,000 abstracts on every key press would block typing.
 * A line break joins the fields, so a one-line search never matches across two.
 * `extras` holds the `SEARCH_EXTRAS` read so far.
 */
export function articleSearchTexts(
    articles: LibraryArticle[],
    extras?: ReadonlyMap<string, ArticleExtras>,
): Map<string, string> {
    return new Map(
        articles.map((article) => [
            article.id,
            [
                article.title,
                extras?.get(article.id)?.abstract,
                ...(article.authors ?? []),
                article.journal_title,
                ...(article.keywords ?? []),
                ...(extras?.get(article.id)?.mesh_terms ?? []),
                article.doi,
                article.pmid,
                article.pmcid,
            ]
                .map((value) => value ?? '')
                .join('\n')
                .toLowerCase(),
        ]),
    );
}

interface ArticleFilter {
    searchTerm: string;
    /** From `articleSearchTexts`; null while there is no search. */
    searchTexts: Map<string, string> | null;
    values: FilterValues;
    /** Articles with a main PDF; null while unknown, which leaves the PDF filter out. */
    mainFileIds: ReadonlySet<string> | null;
    /** An article's source as the list shows it, which is what its filter offers. */
    sourceOf: (articleId: string, ingestionSource: string | null | undefined) => string;
}

export function filterArticles(articles: LibraryArticle[], {searchTerm, searchTexts, values, mainFileIds, sourceOf}: ArticleFilter): LibraryArticle[] {
    const search = searchTerm.toLowerCase();
    const title = ((values.title as string | undefined) ?? '').toLowerCase();
    const author = ((values.authors as string | undefined) ?? '').toLowerCase();
    const journal = ((values.journal_title as string | undefined) ?? '').toLowerCase();
    const year = (values.publication_year ?? {}) as {min?: number; max?: number};
    const keywords = (values.keywords ?? []) as string[];
    const mainFile = (values.has_main_file ?? []) as string[];
    const sources = (values.ingestion_source ?? []) as string[];
    const syncStates = (values.sync_state ?? []) as string[];

    return articles.filter((article) => {
        if (searchTexts && !searchTexts.get(article.id)?.includes(search)) return false;
        if (title.trim() && !(article.title ?? '').toLowerCase().includes(title)) return false;
        if (author.trim() && !article.authors?.some((name) => (name ?? '').toLowerCase().includes(author))) return false;
        if (journal.trim() && !(article.journal_title ?? '').toLowerCase().includes(journal)) return false;
        if (year.min != null || year.max != null) {
            const published = article.publication_year;
            if (published == null) return false;
            if (year.min != null && published < year.min) return false;
            if (year.max != null && published > year.max) return false;
        }
        // Any selected keyword matches, as an exact string; the facets are trimmed.
        if (keywords.length > 0 && !article.keywords?.some((keyword) => keywords.includes((keyword ?? '').trim()))) return false;
        // Both options selected, or none, is no filter.
        if (mainFileIds && mainFile.length === 1 && mainFileIds.has(article.id) !== (mainFile[0] === 'yes')) return false;
        if (sources.length > 0 && !sources.includes(sourceOf(article.id, article.ingestion_source))) return false;
        if (syncStates.length > 0 && !syncStates.includes(article.sync_state ?? 'active')) return false;
        return true;
    });
}

function sortKey(article: LibraryArticle, field: SortField, mainFileIds: ReadonlySet<string> | null): string | number {
    switch (field) {
        case 'title':
            return (article.title ?? '').toLowerCase();
        case 'authors':
            return (article.authors ?? []).join(', ').toLowerCase();
        case 'journal_title':
            return (article.journal_title ?? '').toLowerCase();
        case 'publication_year':
            return article.publication_year || 0;
        case 'has_main_file':
            return mainFileIds?.has(article.id) ? 1 : 0;
        case 'created_at':
            return new Date(article.created_at).getTime();
    }
}

/** A sorted copy; equal articles keep their order. */
export function sortArticles(
    articles: LibraryArticle[],
    field: SortField,
    direction: SortDirection,
    mainFileIds: ReadonlySet<string> | null,
): LibraryArticle[] {
    const sign = direction === 'asc' ? 1 : -1;
    return articles
        .map((article) => ({article, key: sortKey(article, field, mainFileIds)}))
        .sort((a, b) => (a.key < b.key ? -sign : a.key > b.key ? sign : 0))
        .map(({article}) => article);
}

type Facet = {value: string; count: number};

function countFacet(values: Iterable<string | null | undefined>): Facet[] {
    const counts = new Map<string, number>();
    for (const raw of values) {
        const value = raw?.trim();
        if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return Array.from(counts, ([value, count]) => ({value, count})).sort((a, b) => b.count - a.count);
}

/** Suggestions of the filter panel, by filter field: most frequent first, years newest first. */
export function articleFacets(articles: LibraryArticle[]): Record<string, Facet[]> {
    return {
        authors: countFacet(articles.flatMap((article) => article.authors ?? [])),
        journal_title: countFacet(articles.map((article) => article.journal_title)),
        publication_year: countFacet(
            articles.map((article) => (article.publication_year == null ? null : String(article.publication_year))),
        ).sort((a, b) => Number(b.value) - Number(a.value)),
        keywords: countFacet(articles.flatMap((article) => article.keywords ?? [])),
    };
}
