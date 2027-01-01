/**
 * Column labels and cell formatting for the articles data table (full metadata).
 */
import type {Article} from '@/types/article';
import {t} from '@/lib/copy';
import {formatZoteroItemTypeForDisplay} from '@/lib/zoteroItemTypes';

/** Columns after core UI columns (title, PDF, source, authors, journal, year, keywords, DOI, abstract). */
export const ARTICLES_DATA_COLUMN_DEFS: { id: keyof Article; label: string }[] = [
    {id: 'publication_month', label: t('articles', 'listColPublicationMonth')},
    {id: 'publication_day', label: t('articles', 'listColPublicationDay')},
    {id: 'journal_issn', label: t('articles', 'listColJournalIssn')},
    {id: 'journal_eissn', label: t('articles', 'listColJournalEissn')},
    {id: 'journal_publisher', label: t('articles', 'listColJournalPublisher')},
    {id: 'volume', label: t('articles', 'listColVolume')},
    {id: 'issue', label: t('articles', 'listColIssue')},
    {id: 'pages', label: t('articles', 'listColPages')},
    {id: 'pmcid', label: t('articles', 'listColPmcid')},
    {id: 'arxiv_id', label: t('articles', 'listColArxivId')},
    {id: 'pii', label: t('articles', 'listColPii')},
    {id: 'mesh_terms', label: t('articles', 'listColMeshTerms')},
    {id: 'url_landing', label: t('articles', 'listColUrlLanding')},
    {id: 'url_pdf', label: t('articles', 'listColUrlPdf')},
    {id: 'language', label: t('articles', 'listColLanguage')},
    {id: 'article_type', label: t('articles', 'listColArticleType')},
    {id: 'publication_status', label: t('articles', 'listColPublicationStatus')},
    {id: 'open_access', label: t('articles', 'listColOpenAccess')},
    {id: 'license', label: t('articles', 'listColLicense')},
    {id: 'study_design', label: t('articles', 'listColStudyDesign')},
    {id: 'conflicts_of_interest', label: t('articles', 'listColConflictsOfInterest')},
    {id: 'data_availability', label: t('articles', 'listColDataAvailability')},
    {id: 'registration', label: t('articles', 'listColRegistration')},
    {id: 'funding', label: t('articles', 'listColFunding')},
    {id: 'source_payload', label: t('articles', 'listColSourcePayload')},
    {id: 'sync_conflict_log', label: t('articles', 'listColSyncConflictLog')},
    {id: 'hash_fingerprint', label: t('articles', 'listColHashFingerprint')},
    {id: 'source_lineage', label: t('articles', 'listColSourceLineage')},
    {id: 'row_version', label: t('articles', 'listColRowVersion')},
    {id: 'zotero_item_key', label: t('articles', 'listColZoteroItemKey')},
    {id: 'zotero_collection_key', label: t('articles', 'listColZoteroCollectionKey')},
    {id: 'zotero_version', label: t('articles', 'listColZoteroVersion')},
    {id: 'removed_at_source_at', label: t('articles', 'listColRemovedAtSourceAt')},
    {id: 'last_synced_at', label: t('articles', 'listColLastSyncedAt')},
    {id: 'created_at', label: t('articles', 'listColCreatedAt')},
    {id: 'updated_at', label: t('articles', 'listColUpdatedAt')},
];

function truncate(s: string, max: number): string {
    if (s.length <= max) return s;
    return s.slice(0, max) + '\u2026';
}

function jsonPreview(v: unknown): string {
    if (v == null) return '\u2013';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return truncate(s, 80);
}

/** Plain-text cell value for table (tooltip / title can wrap). */
export function formatArticleListCell(article: Partial<Article>, columnId: string): string {
    switch (columnId) {
        case 'publication_month':
            return article.publication_month != null ? String(article.publication_month) : '\u2013';
        case 'publication_day':
            return article.publication_day != null ? String(article.publication_day) : '\u2013';
        case 'journal_issn':
        case 'journal_eissn':
        case 'journal_publisher':
        case 'volume':
        case 'issue':
        case 'pages':
        case 'pmcid':
        case 'arxiv_id':
        case 'pii':
        case 'url_landing':
        case 'url_pdf':
        case 'language':
        case 'publication_status':
        case 'license':
        case 'study_design':
        case 'hash_fingerprint':
        case 'source_lineage':
        case 'zotero_item_key':
        case 'zotero_collection_key': {
            const v = article[columnId as keyof Article];
            if (v == null || v === '') return '\u2013';
            return truncate(String(v), 120);
        }
        case 'article_type':
            return truncate(formatZoteroItemTypeForDisplay(article.article_type), 120);
        case 'mesh_terms': {
            const m = article.mesh_terms;
            if (!m?.length) return '\u2013';
            return truncate(m.filter(Boolean).join(', '), 100);
        }
        case 'open_access':
            if (article.open_access === true) return t('articles', 'listYes');
            if (article.open_access === false) return t('articles', 'listNo');
            return '\u2013';
        case 'conflicts_of_interest':
        case 'data_availability': {
            const v = article[columnId as keyof Article];
            if (v == null || v === '') return '\u2013';
            return truncate(String(v), 100);
        }
        case 'registration':
            return jsonPreview(article.registration);
        case 'funding':
            return jsonPreview(article.funding);
        case 'source_payload':
            return jsonPreview(article.source_payload);
        case 'sync_conflict_log':
            return jsonPreview(article.sync_conflict_log);
        case 'row_version':
            return article.row_version != null ? String(article.row_version) : '\u2013';
        case 'zotero_version':
            return article.zotero_version != null ? String(article.zotero_version) : '\u2013';
        case 'removed_at_source_at':
        case 'last_synced_at':
        case 'created_at':
        case 'updated_at': {
            const v = article[columnId as keyof Article];
            if (v == null || v === '') return '\u2013';
            try {
                return truncate(new Date(String(v)).toISOString().replace('T', ' ').slice(0, 19), 32);
            } catch {
                return truncate(String(v), 24);
            }
        }
        default:
            return '\u2013';
    }
}

/** The Source chip of an article: the register in its own letters, any other source in capitals. */
export function sourceChip(source: string | null | undefined): string {
    if (source?.toLowerCase() === 'clinicaltrials') return t('articles', 'listSourceClinicaltrials');
    return (source ?? 'MANUAL').toUpperCase();
}

/** The articles list's Source filter: a missing source counts as manual, case-insensitively. */
export function matchesSourceFilter(source: string | null | undefined, selected: readonly string[]): boolean {
    return selected.includes((source ?? 'MANUAL').toUpperCase());
}
