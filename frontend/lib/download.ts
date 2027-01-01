// frontend/lib/download.ts
/** Hand the browser a file to save. */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Revoking synchronously can cancel the download in Safari and Firefox.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Save a CSV. It starts with a byte order mark, or Excel reads its accents as other letters. */
export function downloadCsv(csv: string, filename: string): void {
  triggerDownload(new Blob(['\uFEFF', csv], {type: 'text/csv;charset=utf-8'}), filename);
}

/**
 * Save a stored file from its signed link. `download` makes the storage send it as an attachment, so the page
 * stays; a new window would be blocked, as the link is read after the click. Without `filename` it keeps its own.
 */
export function downloadFromUrl(url: string, filename?: string): void {
  const link = new URL(url);
  link.searchParams.set('download', filename ?? '');
  const a = document.createElement('a');
  a.href = link.href;
  a.click();
}
