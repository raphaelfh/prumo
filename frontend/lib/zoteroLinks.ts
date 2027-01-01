/**
 * The way from a Zotero import to the Zotero settings and back. Both ways the
 * history entry says what it is for, so a reload or a shared address does not.
 */
export const ZOTERO_SETTINGS = '/settings?tab=integrations';

/** The state of a link to the settings; `from` is the address of the page that wanted to import. */
export const zoteroImportFrom = ({pathname, search}: {pathname: string; search: string}) => ({
  zoteroImportFrom: pathname + search,
});

/** The address the settings lead back to, or null when nobody came for an import. */
export function zoteroImportOrigin(state: unknown): string | null {
  const from = (state as Partial<ReturnType<typeof zoteroImportFrom>> | null)?.zoteroImportFrom;
  return from ?? null;
}

/** The state of the link back that goes on with the import. */
export const OPEN_ZOTERO_IMPORT = {openZoteroImport: true} as const;

export const opensZoteroImport = (state: unknown): boolean =>
  (state as Partial<typeof OPEN_ZOTERO_IMPORT> | null)?.openZoteroImport === true;
