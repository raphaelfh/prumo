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

/** Every row without a MAIN file; the filter, the PDF column and this count share `has_pdf`. */
export function missingPdfCount(rows: ReadonlyArray<{has_pdf: boolean}>): number {
  return rows.filter((row) => !row.has_pdf).length;
}
