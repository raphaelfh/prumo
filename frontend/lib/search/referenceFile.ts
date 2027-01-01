/**
 * Which kind of file a person picked, told from what is in it; its name decides only when the
 * content does not. prumo reads `ris` and `pubmed`; the others get a sentence that says what the
 * file is and how to make one that can be read (`ImportFileProblem`).
 */
import Papa from 'papaparse';

/** The cap on a file the browser reads: references with abstracts, 25,000 of them. */
export const MAX_REFERENCE_FILE_BYTES = 150_000_000;

export type UnreadableFormat =
  | 'bibtex'
  | 'endnoteExport'
  | 'endnoteLibrary'
  | 'xml'
  | 'csv'
  | 'excel'
  | 'pdf'
  | 'pubmedText';

export type FileFormat = 'ris' | 'pubmed' | UnreadableFormat | 'unknown';

/** The first line of a record in the format PubMed calls "PubMed" (.nbib, or .txt from its Save button). */
export const TAGGED_PMID = /^PMID *- *(\d+)/m;

/** Under which name a table holds the PMIDs, or `undefined`. Of PubMed's own CSV it is the first column. */
export const pmidColumn = (header: readonly string[]): string | undefined =>
  header.find((name) => name.replace(/^\uFEFF/, '').trim().toLowerCase() === 'pmid');

function hasPmidColumn(text: string): boolean {
  const [firstLine] = text.split(/\r|\n/, 1);
  if (!/pmid/i.test(firstLine)) return false;
  return pmidColumn(Papa.parse<string[]>(firstLine).data[0] ?? []) !== undefined;
}

const BY_EXTENSION: Partial<Record<string, UnreadableFormat>> = {
  bib: 'bibtex',
  enw: 'endnoteExport',
  enl: 'endnoteLibrary',
  enlx: 'endnoteLibrary',
  xml: 'xml',
  csv: 'csv',
  tsv: 'csv',
  xls: 'excel',
  xlsx: 'excel',
  pdf: 'pdf',
};

export function fileFormat(name: string, content: string): FileFormat {
  const text = content.replace(/^\uFEFF/, '');
  if (text.startsWith('%PDF-')) return 'pdf';
  if (/^TY {1,2}-/m.test(text)) return 'ris';
  if (TAGGED_PMID.test(text) || hasPmidColumn(text) || /^[\s,;]*\d[\d\s,;]*$/.test(text)) return 'pubmed';
  if (/^[ \t]*@\w+[ \t]*\{/m.test(text)) return 'bibtex';
  if (/^%0 /m.test(text)) return 'endnoteExport';
  if (text.trimStart().startsWith('<?xml')) return 'xml';
  const named = BY_EXTENSION[name.split('.').pop()?.toLowerCase() ?? ''];
  if (named) return named;
  return /\bPMID: \d/.test(text) ? 'pubmedText' : 'unknown';
}
