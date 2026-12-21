/**
 * Parser for RIS files, mapping to the RIS import request records.
 * RIS format: lines "TAG  - value"; records separated by "ER  - ".
 * Ref: https://en.wikipedia.org/wiki/RIS_(file_format)
 */

import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

export interface ParsedRisRecord {
    /** Tag → list of values (repeating tags like AU, KW accumulate) */
    fields: Record<string, string[]>;
}

/** One parsed reference in the shape the RIS import endpoint takes. */
export type RisArticleRecord = components['schemas']['RisArticleRecord'];

const RIS_TAG_REGEX = /^([A-Z0-9]{2})\s{2}-\s(.*)$/;

/**
 * Extracts the first value of a tag, or null
 */
function first(record: ParsedRisRecord, tag: string): string | null {
    const arr = record.fields[tag];
    if (!arr || arr.length === 0) return null;
    const v = arr[0].trim();
    return v === '' ? null : v;
}

/**
 * Returns all values of a tag (e.g. AU, KW) as an array, without empty ones
 */
function all(record: ParsedRisRecord, tag: string): string[] {
    const arr = record.fields[tag];
    if (!arr) return [];
    return arr.map(s => s.trim()).filter(Boolean);
}

/**
 * Parse year (4 digits between 1600 and 2500)
 */
function parseYear(s: string | null): number | null {
    if (!s) return null;
    const m = s.match(/\b(19|20)\d{2}\b/);
    if (!m) return null;
    const y = parseInt(m[0], 10);
    return y >= 1600 && y <= 2500 ? y : null;
}

/**
 * Parse date to month and day (DA or Y1: DD/MM/YYYY, YYYY/MM/DD, or year only)
 */
function parseDateParts(s: string | null): { month: number | null; day: number | null; year: number | null } {
    if (!s) return {month: null, day: null, year: null};
    const trimmed = s.trim();
    // YYYY/MM/DD ou YYYY-MM-DD
    const iso = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (iso) {
        const month = parseInt(iso[2], 10);
        const day = parseInt(iso[3], 10);
        return {
            year: parseInt(iso[1], 10),
            month: month >= 1 && month <= 12 ? month : null,
            day: day >= 1 && day <= 31 ? day : null,
        };
    }
    // DD/MM/YYYY
    const dmy = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) {
        const day = parseInt(dmy[1], 10);
        const month = parseInt(dmy[2], 10);
        return {
            year: parseInt(dmy[3], 10),
            month: month >= 1 && month <= 12 ? month : null,
            day: day >= 1 && day <= 31 ? day : null,
        };
    }
    const y = parseYear(trimmed);
    return {year: y, month: null, day: null};
}

/**
 * Build page string from SP and EP
 */
function buildPages(record: ParsedRisRecord): string | null {
    const sp = first(record, 'SP');
    const ep = first(record, 'EP');
    if (sp && ep) return `${sp}-${ep}`;
    if (sp) return sp;
    if (ep) return ep;
    return null;
}

/**
 * Keywords: multiple KW or single with separators (; or ,)
 */
function buildKeywords(record: ParsedRisRecord): string[] | null {
    const kwList = all(record, 'KW');
    if (kwList.length === 0) return null;
    const expanded: string[] = [];
    for (const kw of kwList) {
        const parts = kw.split(/[;,]/).map(p => p.trim()).filter(Boolean);
        expanded.push(...parts);
    }
    return expanded.length > 0 ? expanded : null;
}

/**
 * URLs: first → url_landing; if more or contains "pdf" → url_pdf
 */
function buildUrls(record: ParsedRisRecord): { url_landing: string | null; url_pdf: string | null } {
    const urls = all(record, 'UR');
    if (urls.length === 0) return {url_landing: null, url_pdf: null};
    const lower = urls.map(u => u.toLowerCase());
    const pdfIndex = lower.findIndex(u => u.includes('pdf') || u.endsWith('.pdf'));
    const urlLanding = urls[0] || null;
    const urlPdf = pdfIndex >= 0 ? urls[pdfIndex] : (urls.length > 1 ? urls[1] : null);
    return {url_landing: urlLanding, url_pdf: urlPdf};
}

/**
 * Parse RIS file content into records.
 */
export function parseRisFile(content: string): ParsedRisRecord[] {
    const records: ParsedRisRecord[] = [];
    const blocks = content.split(/\r?\n\s*ER\s{2}-\s*\r?\n/i);
    for (const block of blocks) {
        const fields: Record<string, string[]> = {};
        const lines = block.split(/\r?\n/);
        for (const line of lines) {
            const match = line.match(RIS_TAG_REGEX);
            if (!match) continue;
            const tag = match[1];
            const value = match[2];
            if (!fields[tag]) fields[tag] = [];
            fields[tag].push(value);
        }
        if (Object.keys(fields).length > 0) records.push({fields});
    }
    return records.filter(r => Object.keys(r.fields).length > 0);
}

/**
 * Maps an RIS record to the import endpoint's record (snake_case). The server
 * adds the project, the provenance and the identity key.
 */
export function mapRisRecordToArticle(record: ParsedRisRecord): RisArticleRecord {
    const title = first(record, 'TI') ?? first(record, 'T1') ?? t('articles', 'risNoTitle');
    const authors = all(record, 'AU');
    const py = parseYear(first(record, 'PY'));
    const da = parseDateParts(first(record, 'DA'));
    const y1 = parseDateParts(first(record, 'Y1'));
    const year = py ?? da.year ?? y1.year;
    const month = da.month ?? y1.month;
    const day = da.day ?? y1.day;
    const {url_landing, url_pdf} = buildUrls(record);

    return {
        title,
        abstract: first(record, 'AB'),
        language: first(record, 'LA'),
        publication_year: year,
        publication_month: month,
        publication_day: day,
        journal_title: first(record, 'JO') ?? first(record, 'JF') ?? first(record, 'T2'),
        journal_issn: first(record, 'SN'),
        journal_publisher: first(record, 'PB'),
        volume: first(record, 'VL'),
        issue: first(record, 'IS'),
        pages: buildPages(record),
        article_type: first(record, 'TY'),
        doi: first(record, 'DO'),
        pmid: first(record, 'PMID') ?? first(record, 'PM'),
        keywords: buildKeywords(record),
        authors: authors.length > 0 ? authors : null,
        url_landing,
        url_pdf,
        ris_fields: record.fields,
    };
}
