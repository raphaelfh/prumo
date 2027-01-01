/** The state of the link from the Zotero settings back to the page that goes on with the import. */
export const OPEN_ZOTERO_IMPORT = {openZoteroImport: true} as const;

export const opensZoteroImport = (state: unknown): boolean =>
  (state as Partial<typeof OPEN_ZOTERO_IMPORT> | null)?.openZoteroImport === true;
