/**
 * Parser for RIS files, mapping to the RIS import request records.
 * RIS format: lines "TAG  - value"; a record runs from "TY" to "ER".
 * Sites differ in their tags and layout: see the search module design, section 12.
 * Ref: https://en.wikipedia.org/wiki/RIS_(file_format)
 */

import {decodeCharacterReferences, splitDecodedOnSemicolons} from '@/lib/characterReferences';
import type {components} from '@/types/api/schema';

export interface ParsedRisRecord {
    /** File line of the record's TY, from 1. */
    line: number;
    /** Tag → list of values (repeating tags like AU, KW accumulate) */
    fields: Record<string, string[]>;
}

/** A line the parser could not attach to any tag. */
export interface UnreadRisLine {
    line: number;
    text: string;
}

export interface ParsedRisFile {
    records: ParsedRisRecord[];
    unreadLines: UnreadRisLine[];
}

export type RisEncoding = 'utf-8' | 'utf-16' | 'windows-1252';

/** One parsed reference in the shape the RIS import endpoint takes. */
export type RisArticleRecord = components['schemas']['RisArticleRecord'];

/** Tags of the RIS standard. CT is left out on purpose: it is a word in medical abstracts. */
const RIS_TAGS = new Set([
    'TY', 'ER', 'TI', 'T1', 'T2', 'T3', 'ST', 'AU', 'A1', 'A2', 'A3', 'A4', 'AB', 'N1', 'N2', 'KW',
    'PY', 'Y1', 'Y2', 'DA', 'JF', 'JO', 'JA', 'J2', 'VL', 'IS', 'SP', 'EP', 'SN', 'DO', 'UR', 'AN',
    'ID', 'DB', 'DP', 'LA', 'AD', 'CY', 'PB', 'ET', 'RN', 'PM', 'SF',
    'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'M1', 'M2', 'M3', 'L1', 'L2', 'L3', 'L4',
    'U1', 'U2', 'U3', 'U4', 'U5',
]);

/** Tags whose untagged following lines are further values, not the rest of a wrapped one. */
const LIST_TAGS = new Set(['KW', 'AU', 'A1', 'UR']);

/** `s`: a value may hold U+2028 or U+2029, which `.` alone does not match. */
const TAG_LINE = /^([A-Z][A-Z0-9])( +)-(?: (.*))?$/s;
/** No space after the dash counts only behind the two spaces of a tag line: "C3-mediated" is text. */
const MALFORMED_TAG_LINE = /^([A-Z][A-Z0-9])(?: *[-–—] | {2}-\S)/;
const MAX_UNREAD_TEXT = 200;

/** Any tag takes two spaces before the dash; one space is read only for a tag of the standard. */
function readTagLine(line: string): {tag: string; value: string} | null {
    const match = TAG_LINE.exec(line);
    if (!match) return null;
    const [, tag, spaces, value = ''] = match;
    if (spaces.length !== 2 && !(spaces.length === 1 && RIS_TAGS.has(tag))) return null;
    return {tag, value: value.trim()};
}

/**
 * Decode the bytes of a RIS file: UTF-8, else UTF-16 by its byte-order mark, else Windows-1252.
 */
export function decodeRisFile(bytes: ArrayBuffer): {text: string; encoding: RisEncoding} {
    const read = (label: string, encoding: RisEncoding, fatal = false) => ({
        text: new TextDecoder(label, {fatal}).decode(bytes).replaceAll('\u0000', ''),
        encoding,
    });
    try {
        return read('utf-8', 'utf-8', true);
    } catch {
        const [first, second] = new Uint8Array(bytes);
        if (first === 0xff && second === 0xfe) return read('utf-16le', 'utf-16');
        if (first === 0xfe && second === 0xff) return read('utf-16be', 'utf-16');
        return read('windows-1252', 'windows-1252');
    }
}

/**
 * Parse RIS text into records, listing the lines it could not read.
 */
export function parseRisFile(text: string): ParsedRisFile {
    const records: ParsedRisRecord[] = [];
    const unreadLines: UnreadRisLine[] = [];
    let record: ParsedRisRecord | null = null;
    // The tag an untagged line continues; null after a line that could not be read.
    let currentTag: string | null = null;
    // The lines of the last value read: joined once, when it ends, so a long one takes linear time.
    let open: {values: string[]; parts: string[]} | null = null;
    const closeValue = () => {
        if (open) open.values[open.values.length - 1] = open.parts.filter(Boolean).join(' ');
        open = null;
    };

    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    lines.forEach((line, index) => {
        const lineNumber = index + 1;
        const unread = () => unreadLines.push({line: lineNumber, text: line.slice(0, MAX_UNREAD_TEXT)});
        const tagLine = readTagLine(line);

        if (tagLine) {
            closeValue();
            const {tag, value} = tagLine;
            if (tag === 'TY') {
                record = {line: lineNumber, fields: {}};
                records.push(record);
            }
            if (!record) {
                unread();
            } else if (tag === 'ER') {
                record = null;
            } else {
                const values = (record.fields[tag] ??= []);
                values.push(value);
                if (!LIST_TAGS.has(tag)) open = {values, parts: [value]};
                currentTag = tag;
            }
            return;
        }

        const rest = line.trim();
        if (!record || !rest) return;
        const malformed = RIS_TAGS.has(MALFORMED_TAG_LINE.exec(line)?.[1] ?? '');
        if (malformed || currentTag === null || currentTag === 'TY') {
            unread();
            closeValue();
            currentTag = null;
            return;
        }
        if (open) open.parts.push(rest);
        else record.fields[currentTag].push(rest);
    });
    closeValue();

    return {records, unreadLines};
}

/**
 * Returns all values of a tag (e.g. AU, KW) as an array, without empty ones
 */
function all(record: ParsedRisRecord, tag: string): string[] {
    return (record.fields[tag] ?? []).filter(Boolean);
}

/**
 * The first value of the first of these tags that has one, or null
 */
export function first(record: ParsedRisRecord, ...tags: string[]): string | null {
    return tags.flatMap(tag => all(record, tag))[0] ?? null;
}

/** Like `all`, as a person reads it: `ris_fields` alone keeps the references of the file. */
function decoded(record: ParsedRisRecord, tag: string): string[] {
    return all(record, tag).map(decodeCharacterReferences);
}

function firstDecoded(record: ParsedRisRecord, ...tags: string[]): string | null {
    const value = first(record, ...tags);
    return value === null ? null : decodeCharacterReferences(value);
}

/**
 * Year: the first four digits of PY, else Y1, else DA (between 1600 and 2500)
 */
function buildYear(record: ParsedRisRecord): number | null {
    for (const tag of ['PY', 'Y1', 'DA']) {
        const year = Number(first(record, tag)?.match(/\d{4}/)?.[0]);
        if (year >= 1600 && year <= 2500) return year;
    }
    return null;
}

/**
 * Parse date to month and day (DA or Y1: DD/MM/YYYY or YYYY/MM/DD)
 */
function parseMonthDay(s: string | null): { month: number | null; day: number | null } {
    // YYYY/MM/DD or YYYY-MM-DD
    const iso = s?.match(/^\d{4}[-/](\d{1,2})[-/](\d{1,2})$/);
    // DD/MM/YYYY
    const dmy = s?.match(/^(\d{1,2})[-/](\d{1,2})[-/]\d{4}$/);
    const month = Number(iso?.[1] ?? dmy?.[2]);
    const day = Number(iso?.[2] ?? dmy?.[1]);
    return {
        month: month >= 1 && month <= 12 ? month : null,
        day: day >= 1 && day <= 31 ? day : null,
    };
}

const LINK = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i;

/**
 * Build page string from SP and EP. LILACS also writes links there: a link is not a page.
 */
function buildPages(record: ParsedRisRecord): string | null {
    const page = (tag: string) => all(record, tag).find(value => !LINK.test(value));
    const sp = page('SP');
    const ep = page('EP');
    if (sp && ep) return `${sp}-${ep}`;
    if (sp) return sp;
    if (ep) return ep;
    return null;
}

/**
 * Keywords: multiple KW, or one with several terms split by ";". A comma belongs to the term.
 */
function buildKeywords(record: ParsedRisRecord): string[] | null {
    const keywords = all(record, 'KW').flatMap(splitDecodedOnSemicolons).map(p => p.trim()).filter(Boolean);
    return keywords.length > 0 ? keywords : null;
}

/**
 * URLs: the first → url_landing; the first that says "pdf" → url_pdf
 */
function buildUrls(record: ParsedRisRecord): { url_landing: string | null; url_pdf: string | null } {
    const urls = all(record, 'UR');
    return {url_landing: urls[0] ?? null, url_pdf: urls.find(u => u.toLowerCase().includes('pdf')) ?? null};
}

const DOI_PREFIX = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)\s*/i;
const DOI_LINK = /^https?:\/\/(?:dx\.)?doi\.org\/(\S+)/i;

/**
 * DOI from DO without its prefix, else from the first doi.org link in L2, then UR
 */
function buildDoi(record: ParsedRisRecord): string | null {
    const doi = first(record, 'DO');
    if (doi) return doi.replace(DOI_PREFIX, '');
    for (const link of [...all(record, 'L2'), ...all(record, 'UR')]) {
        const found = DOI_LINK.exec(link);
        if (found) return found[1];
    }
    return null;
}

/** Whether an address in this tag is on this domain or a subdomain of it; the scheme may be missing. */
export function pointsTo(record: ParsedRisRecord, tag: string, domain: string): boolean {
    return all(record, tag).some(address => {
        const host = /^(?:https?:\/\/)?(?:[^/?#@]*@)?([^/?#:]+)/i.exec(address)?.[1]?.toLowerCase();
        return host === domain || (host?.endsWith(`.${domain}`) ?? false);
    });
}

/** The value of the tag where the site that wrote the record puts the PubMed id. */
function sitePubMedId(record: ParsedRisRecord): string | null {
    if (pointsTo(record, 'UR', 'embase.com')) return first(record, 'C5');
    if (pointsTo(record, 'UR', 'scopus.com')) return first(record, 'C2');
    if (pointsTo(record, 'DP', 'bvsalud.org')) {
        // "mdl-" is a PubMed id whatever DB says; a bare number is one only in MEDLINE.
        const id = first(record, 'ID');
        if (id?.startsWith('mdl-')) return id.slice(4);
        return first(record, 'DB') === 'MEDLINE' ? id : null;
    }
    return null;
}

function buildPmid(record: ParsedRisRecord): string | null {
    const isId = (value: string | null): value is string => /^\d{1,8}$/.test(value ?? '');
    return [first(record, 'PM'), sitePubMedId(record)].find(isId) ?? null;
}

/**
 * Maps an RIS record to the import endpoint's record (snake_case). The server
 * adds the project, the provenance and the identity key. A record with no title
 * keeps an empty one, which the server reports.
 */
export function mapRisRecordToArticle(record: ParsedRisRecord): RisArticleRecord {
    // A1 and AU both name authors; the tag that comes first in the record goes first.
    const authorTags = Object.keys(record.fields).filter(tag => tag === 'A1' || tag === 'AU');
    const authors = [...new Set(authorTags.flatMap(tag => decoded(record, tag)))];
    const abstractTag = all(record, 'AB').length > 0 ? 'AB' : 'N2';
    const da = parseMonthDay(first(record, 'DA'));
    const y1 = parseMonthDay(first(record, 'Y1'));
    const {url_landing, url_pdf} = buildUrls(record);

    return {
        title: firstDecoded(record, 'TI', 'T1', 'ST') ?? '',
        abstract: decoded(record, abstractTag).join('\n\n') || null,
        language: first(record, 'LA'),
        publication_year: buildYear(record),
        publication_month: da.month ?? y1.month,
        publication_day: da.day ?? y1.day,
        journal_title: firstDecoded(record, 'T2', 'JF', 'JO', 'JA', 'J2'),
        journal_issn: first(record, 'SN'),
        journal_publisher: first(record, 'PB'),
        volume: first(record, 'VL'),
        issue: first(record, 'IS'),
        pages: buildPages(record),
        article_type: first(record, 'TY'),
        doi: buildDoi(record),
        pmid: buildPmid(record),
        keywords: buildKeywords(record),
        authors: authors.length > 0 ? authors : null,
        url_landing,
        url_pdf,
        ris_fields: record.fields,
    };
}
