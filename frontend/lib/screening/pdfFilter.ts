/** The full-text PDF filter lives in the URL (`?pdf=`) so a deep link reproduces it. */
export type PdfFilter = 'missing' | 'attached';

const PDF_PARAM = 'pdf';

export function readPdfFilter(params: URLSearchParams): PdfFilter | null {
  const value = params.get(PDF_PARAM);
  return value === 'missing' || value === 'attached' ? value : null;
}

export function writePdfFilter(params: URLSearchParams, value: PdfFilter | null): void {
  if (value === null) params.delete(PDF_PARAM);
  else params.set(PDF_PARAM, value);
}

/**
 * THE missing PDF: a report without a MAIN file and without an outcome. One that is excluded or Not
 * retrieved waits for no file. The Overview's `missing_pdfs` is the same set.
 */
export const needsPdf = (row: {has_pdf: boolean; outcome: string | null}): boolean => !row.has_pdf && row.outcome === null;

export function missingPdfCount(rows: ReadonlyArray<Parameters<typeof needsPdf>[0]>): number {
  return rows.filter(needsPdf).length;
}
