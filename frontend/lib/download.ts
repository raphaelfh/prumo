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
