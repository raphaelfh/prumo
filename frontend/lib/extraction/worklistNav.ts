/**
 * Next-in-order article, or null at end-of-queue / unknown current.
 *
 * Status-aware preference ("skip already-ready articles") is deferred: the
 * worklist does not yet carry per-article run status (needs a batch-runs
 * endpoint). See docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-20-extraction-header-refinement-design.md §10.
 */
export function nextArticleTarget<T extends { id: string }>(articles: T[], currentId: string): T | null {
  const idx = articles.findIndex((a) => a.id === currentId);
  return idx < 0 ? null : (articles[idx + 1] ?? null);
}
