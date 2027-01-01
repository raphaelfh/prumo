/** The public address of the app, for links that leave it: `VITE_SITE_URL`, else where it runs now. */
export function siteOrigin(): string {
  try {
    return new URL(import.meta.env.VITE_SITE_URL?.trim() ?? '').origin;
  } catch {
    return window.location.origin;
  }
}
