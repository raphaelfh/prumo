/**
 * What the Articles list can filter, sort and show: its filter fields, its
 * columns with their widths, and which of them show until a person chooses.
 */
import type {FilterFieldConfig, FilterValues} from "@/components/shared/list";
import {ARTICLES_DATA_COLUMN_DEFS} from "@/lib/articlesListDisplay";
import type {SortField} from "@/lib/articlesListFilter";
import {t} from "@/lib/copy";
import {type ArticleExtraColumn, isLibraryColumn} from "@/lib/libraryArticle";

export const ARTICLES_FILTER_FIELDS: FilterFieldConfig[] = [
    {id: 'title', label: t('articles', 'listColTitle'), type: 'text', placeholder: t('articles', 'listSearchTitlePlaceholder')},
    {id: 'authors', label: t('articles', 'listColAuthors'), type: 'text', placeholder: t('articles', 'listSearchAuthorPlaceholder')},
    {id: 'journal_title', label: t('articles', 'listColJournal'), type: 'text', placeholder: t('articles', 'listSearchJournalPlaceholder')},
    {
        id: 'publication_year',
        label: t('articles', 'listColYear'),
        type: 'numericRange',
        minBound: 1990,
        maxBound: new Date().getFullYear(),
        step: 1
    },
    {
        id: 'keywords',
        label: t('articles', 'listColKeywords'),
        type: 'facetMultiSelect',
        placeholder: t('articles', 'listFilterKeywordsSearchPlaceholder'),
        facetNoDataMessage: t('articles', 'listFilterKeywordsNoData'),
        facetNoMatchesMessage: t('articles', 'listFilterKeywordsNoMatches'),
    },
    {
        id: 'has_main_file', label: t('articles', 'listColPdf'), type: 'categorical', options: [
            {value: 'yes', label: t('articles', 'listHasPdf')},
            {value: 'no', label: t('articles', 'listNoPdf')},
        ]
    },
    // Its options are the sources the list holds (ArticlesList).
    {id: 'ingestion_source', label: t('articles', 'listColSource'), type: 'categorical', options: []},
    {
        id: 'sync_state', label: t('articles', 'listFilterSyncState'), type: 'categorical', options: [
            {value: 'active', label: t('articles', 'listFilterSyncActive')},
            {value: 'removed_at_source', label: t('articles', 'listFilterSyncRemoved')},
            {value: 'conflict', label: t('articles', 'listFilterSyncConflict')},
        ]
    },
    // Offered only when the project has some (ArticlesList).
    {
        id: 'removed_duplicates', label: t('articles', 'listFilterRemoved'), type: 'categorical',
        emptyLabel: t('articles', 'listFilterRemovedLeftOut'), options: [
            {value: 'shown', label: t('articles', 'listFilterRemovedShown')},
        ]
    },
];

export const INITIAL_ARTICLES_FILTER_VALUES: FilterValues = {
    title: '',
    authors: '',
    journal_title: '',
    publication_year: {},
    keywords: '',
    has_main_file: [],
    ingestion_source: [],
    sync_state: [],
    removed_duplicates: [],
};

export const DEFAULT_SORT = {field: 'publication_year', direction: 'desc'} as const;

/** Data column configuration for header (DRY). id = key in columnWidths. Its width class is in `ARTICLE_COLUMN_CLASS`. */
export const TABLE_COLUMNS: Array<{
    id: string;
    label: string;
    sortField?: SortField;
    visibleKey?: string;
    /** The column of the table that the list itself does not read (`loadArticleExtras`). */
    extra?: ArticleExtraColumn;
}> = [
    {id: 'title', label: t('articles', 'listColTitle'), sortField: 'title'},
    {
        id: 'pdf',
        label: t('articles', 'listColPdf'),
        sortField: 'has_main_file',
        visibleKey: 'pdf',
    },
    {
        id: 'source',
        label: t('articles', 'listColSource'),
        visibleKey: 'source',
    },
    {
        id: 'authors',
        label: t('articles', 'listColAuthors'),
        sortField: 'authors',
        visibleKey: 'authors',
    },
    {
        id: 'journal',
        label: t('articles', 'listColJournal'),
        sortField: 'journal_title',
        visibleKey: 'journal',
    },
    {
        id: 'year',
        label: t('articles', 'listColYear'),
        sortField: 'publication_year',
        visibleKey: 'year',
    },
    {id: 'screening', label: t('screening', 'columnScreening'), visibleKey: 'screening'},
    {id: 'keywords', label: t('articles', 'listColKeywords'), visibleKey: 'keywords'},
    {id: 'doi', label: t('articles', 'listColDoi'), visibleKey: 'doi'},
    {id: 'abstract', label: t('articles', 'listColAbstract'), visibleKey: 'abstract', extra: 'abstract'},
    ...ARTICLES_DATA_COLUMN_DEFS.map((d) => ({
        id: d.id,
        label: d.label,
        visibleKey: d.id,
        extra: isLibraryColumn(d.id) ? undefined : d.id,
    })),
];

/** Default: only core bibliographic columns; extended metadata off unless user enables. */
function buildDefaultVisibleColumns(): Record<string, boolean> {
    const d: Record<string, boolean> = {
        title: true,
        pdf: true,
        source: false,
        authors: true,
        journal: true,
        year: true,
        screening: true,
        keywords: true,
        doi: true,
        abstract: false,
    };
    for (const {id} of ARTICLES_DATA_COLUMN_DEFS) {
        d[id] = false;
    }
    return d;
}

export const DEFAULT_VISIBLE_COLUMNS = buildDefaultVisibleColumns();

/** Up to Screening, with its longest chip, they fit beside the open sidebar at 1280. */
export const DEFAULT_COLUMN_WIDTHS: Record<string, number> = {
    title: 280,
    pdf: 100,
    source: 150,
    authors: 120,
    journal: 132,
    year: 80,
    screening: 204,
    keywords: 160,
    doi: 200,
    abstract: 220,
};
for (const {id} of ARTICLES_DATA_COLUMN_DEFS) {
    if (DEFAULT_COLUMN_WIDTHS[id] == null) {
        DEFAULT_COLUMN_WIDTHS[id] = id.includes('payload') || id.includes('conflict') ? 160 : 120;
    }
}
