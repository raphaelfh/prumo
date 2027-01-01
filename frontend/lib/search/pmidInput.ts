/**
 * Turns what the user supplies (pasted text, a file PubMed saved) into a PMID
 * list, or into the one reason it cannot be sent. Of a file only the PMIDs are
 * read: the records themselves come from PubMed. Pure of React: the file read
 * lives here so no component needs a `try` around IO.
 */
import Papa from 'papaparse';

import {decodeRisFile} from '@/lib/risParser';
import {
  fileFormat,
  MAX_REFERENCE_FILE_BYTES,
  pmidColumn,
  TAGGED_PMID,
  type FileFormat,
} from '@/lib/search/referenceFile';

export const MAX_PMIDS = 10_000;

/** `withoutPmid`: records of the file that have none, so nothing can bring them in. */
type PmidList = {ok: true; pmids: string[]; withoutPmid: number};
export type PmidParseResult = PmidList | {ok: false; error: 'empty' | 'invalid' | 'too_many'; invalid?: string[]};
export type PmidFileResult =
  | PmidParseResult
  | {ok: false; error: 'file_too_large' | 'unreadable'}
  | {ok: false; error: 'format'; format: Exclude<FileFormat, 'pubmed'>};

const PMID = /^[0-9]{1,10}$/;
const INVALID_SHOWN = 5;

function validate(tokens: string[], withoutPmid = 0): PmidParseResult {
  if (tokens.length === 0) return {ok: false, error: 'empty'};
  const invalid = tokens.filter((token) => !PMID.test(token));
  if (invalid.length > 0) return {ok: false, error: 'invalid', invalid: invalid.slice(0, INVALID_SHOWN)};
  if (tokens.length > MAX_PMIDS) return {ok: false, error: 'too_many'};
  return {ok: true, pmids: tokens, withoutPmid};
}

/** Repeats are kept: the API counts them in `duplicate_in_request`. */
export function parsePmidText(text: string): PmidParseResult {
  return validate(text.split(/[\s,;]+/).filter((token) => token !== ''));
}

/** Records stand apart by an empty line; a tag starts its line, so what a record cites is not read. */
function parseTagged(text: string): PmidParseResult {
  const records = text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((record) => record.split('\n').filter((line) => /^[A-Z]{2,4} *- /.test(line)))
    .filter((tags) => tags.length > 0);
  const pmids = records.flatMap((tags) => {
    const pmid = tags.map((line) => TAGGED_PMID.exec(line)?.[1]).find((found) => found !== undefined);
    return pmid === undefined ? [] : [pmid];
  });
  return validate(pmids, records.length - pmids.length);
}

function parseTable(text: string): PmidParseResult {
  const {data, meta} = Papa.parse<Record<string, string>>(text, {header: true, skipEmptyLines: true});
  const column = pmidColumn(meta.fields ?? []);
  const values = data.map((row) => (column === undefined ? '' : (row[column] ?? '').trim())).filter((value) => value !== '');
  return validate(values, data.length - values.length);
}

export async function readPmidFile(file: File): Promise<PmidFileResult> {
  if (file.size > MAX_REFERENCE_FILE_BYTES) return {ok: false, error: 'file_too_large'};
  const bytes = await file.arrayBuffer().catch(() => null);
  if (bytes === null) return {ok: false, error: 'unreadable'};
  const {text} = decodeRisFile(bytes);
  const format = fileFormat(file.name, text);
  if (format !== 'pubmed') return {ok: false, error: 'format', format};
  if (TAGGED_PMID.test(text)) return parseTagged(text);
  return /pmid/i.test(text) ? parseTable(text) : parsePmidText(text);
}
